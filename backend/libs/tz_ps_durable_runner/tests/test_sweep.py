"""The sweeps: the only jobs and imports they touch are the ones no workflow will run."""

from __future__ import annotations

import contextlib
import logging
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from dbos import DBOS, SetEnqueueOptions, SetWorkflowID, WorkflowStatusString
from tz_ps_datawarehouse import ImportStore, StorageConfig, build_import_store
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DbosImportExecutor,
    DurableConfig,
    DurableRuntime,
    discard_networks_of_cancelled_imports,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
    submit_stranded_imports,
)
from tz_ps_durable_runner.runtime import IMPORT_QUEUE_NAME, import_durably
from tz_ps_models import (
    FailureReason,
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    JobStatus,
    NewVersionTarget,
    Outcome,
    RecordResult,
    StoredVersionInput,
    VersionId,
)
from tz_ps_testing.dbos_tables import update_workflow_to_another_executor

RUN = "run-1"
_TIMEOUT_SECONDS = 30.0
_OLDER_VERSION = "0"


class RecordingCompletion:
    def __init__(self, store: SqliteRunStore) -> None:
        self._store = store
        self.failed: list[str] = []

    def record_outcome(self, job_id: str, outcome: Outcome) -> RecordResult:
        self.failed.append(job_id)
        return self._store.record_outcome(job_id, outcome)


@pytest.fixture
def store(tmp_path: Path) -> SqliteRunStore:
    return SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url)


def test_a_job_that_was_never_dispatched_is_failed(store: SqliteRunStore) -> None:
    job_id = store.create_job(RUN)

    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == [job_id]

    job = store.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_the_failure_goes_through_the_completion_seam(store: SqliteRunStore) -> None:
    # Not straight to the store: the seam is what releases anything waiting.
    job_id = store.create_job(RUN)
    completion = RecordingCompletion(store)

    mark_stranded_jobs_failed(store, completion)

    assert completion.failed == [job_id]


def test_a_finished_job_is_left_alone(store: SqliteRunStore) -> None:
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_failure(FailureReason.INFEASIBLE))

    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == []


def test_the_sweep_logs_one_warning_with_the_count_and_the_first_id(
    store: SqliteRunStore, caplog: pytest.LogCaptureFixture
) -> None:
    job_ids = [store.create_job(RUN) for _ in range(3)]

    # Act
    with caplog.at_level(logging.DEBUG, logger="tz_ps_durable_runner.sweep"):
        stranded = mark_stranded_jobs_failed(store, RecordingCompletion(store))

    # Assert
    warnings = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert "3" in message
    assert stranded[0] in message
    assert all(job_id not in message for job_id in stranded[1:])
    assert sorted(stranded) == sorted(job_ids)


def test_nothing_pending_means_nothing_failed(store: SqliteRunStore) -> None:
    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == []


class ImportSteps:
    """Blocks in the save step until released, so a test can look at a live workflow.
    While ``fails_to_record``, every attempt of the outcome step raises, the one exit that
    leaves the workflow ended without an outcome."""

    def __init__(self, store: ImportStore) -> None:
        self._store = store
        self.imported: list[str] = []
        self.recorded: list[str] = []
        self.discarded: list[str] = []
        self.fails_to_record = False
        self.started = threading.Event()
        self.release = threading.Event()

    def mark_running(self, import_id: str) -> ImportStatus:
        return self._store.mark_running(import_id)

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        return None

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._store.mark_saving(import_id)

    def save_read_network(self, import_id: str) -> ImportOutcome:
        self.imported.append(import_id)
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        return ImportOutcome.build_success(VersionId("v1"))

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        if self.fails_to_record:
            raise RuntimeError("the outcome step broke")
        self.recorded.append(import_id)
        self._store.record_outcome(import_id, outcome)

    def discard_cancelled_network(self, import_id: str) -> None:
        self.discarded.append(import_id)


@pytest.fixture
def imports(tmp_path: Path) -> ImportStore:
    return build_import_store(StorageConfig(root_path=str(tmp_path)))


def _wait_for_the_workflows_to_end() -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    unfinished = [WorkflowStatusString.PENDING.value, WorkflowStatusString.ENQUEUED.value]
    while DBOS.list_workflows(status=unfinished, load_input=False, load_output=False):
        if time.monotonic() > deadline:
            raise AssertionError(f"a workflow was still running after {_TIMEOUT_SECONDS}s")
        time.sleep(0.02)


# A workflow left running when the runtime stops keeps retrying its outcome step, and the
# next test's runtime then answers it: that test records an import it never submitted.
@contextlib.contextmanager
def _running_imports(runtime: DurableRuntime, steps: ImportSteps) -> Iterator[ImportSteps]:
    start_durable_runtime(replace(runtime, imports=steps))
    try:
        yield steps
    finally:
        steps.release.set()
        try:
            _wait_for_the_workflows_to_end()
        finally:
            stop_durable_runtime()


@pytest.fixture
def import_steps(
    imports: ImportStore, runtime_for: Callable[..., DurableRuntime], recording_work: Any
) -> Iterator[ImportSteps]:
    with _running_imports(runtime_for(recording_work()), ImportSteps(imports)) as steps:
        yield steps


class _SlowSaveSteps(ImportSteps):
    """Still saving for half a second after the release, so a teardown that does not wait
    stops the runtime before the outcome step runs."""

    def save_read_network(self, import_id: str) -> ImportOutcome:
        outcome = super().save_read_network(import_id)
        time.sleep(0.5)
        return outcome


def test_no_import_workflow_outlives_the_runtime_its_test_started(
    imports: ImportStore, runtime_for: Callable[..., DurableRuntime], recording_work: Any
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    steps = _SlowSaveSteps(imports)

    # Act
    with _running_imports(runtime_for(recording_work()), steps):
        DbosImportExecutor(imports).submit_import(import_id)
        assert steps.started.wait(timeout=_TIMEOUT_SECONDS)

    # Assert
    assert imports.get(import_id).outcome is not None


def _submit_import(store: ImportStore) -> str:
    request = ImportRequest(
        project="acme",
        name="iberia",
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name="iberia.nc",
        staged_file="0123.nc",
    )
    return store.submit(request).import_id


def _wait_for_the_outcome(store: ImportStore, import_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while store.get(import_id).outcome is None and time.monotonic() < deadline:
        time.sleep(0.02)
    assert store.get(import_id).outcome is not None, f"import {import_id!r} has no outcome"


def test_an_import_claimed_but_never_enqueued_runs_under_its_claimed_workflow(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    workflow_id = f"{import_id}:00000000"
    imports.record_dispatch(import_id, workflow_id)
    import_steps.release.set()

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    assert submitted == [import_id]
    _wait_for_the_outcome(imports, import_id)
    assert imports.get(import_id).status is ImportStatus.SUCCEEDED
    assert imports.get(import_id).workflow_id == workflow_id
    assert DBOS.get_workflow_status(workflow_id) is not None


def test_an_import_nothing_claimed_is_claimed_and_run(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    import_steps.release.set()

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    assert submitted == [import_id]
    _wait_for_the_outcome(imports, import_id)
    assert imports.get(import_id).status is ImportStatus.SUCCEEDED
    assert imports.get(import_id).workflow_id is not None


def test_an_import_whose_workflow_is_running_is_left_alone(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    DbosImportExecutor(imports).submit_import(import_id)
    assert import_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    workflow_id = imports.get(import_id).workflow_id

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    assert (submitted, imports.get(import_id).workflow_id) == ([], workflow_id)


def test_an_import_whose_workflow_an_older_version_wrote_runs_again_under_a_new_one(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    stranded = f"{import_id}:00000000"
    imports.record_dispatch(import_id, stranded)
    with SetWorkflowID(stranded), SetEnqueueOptions(app_version=_OLDER_VERSION):
        DBOS.enqueue_workflow(IMPORT_QUEUE_NAME, import_durably, import_id)
    import_steps.release.set()

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    assert submitted == [import_id]
    _wait_for_the_outcome(imports, import_id)
    rerun = imports.get(import_id)
    assert rerun.status is ImportStatus.SUCCEEDED
    assert rerun.workflow_id not in (None, stranded)
    old = DBOS.get_workflow_status(stranded)
    assert old is not None and old.status == WorkflowStatusString.CANCELLED.value


class _RefusingStore:
    def __init__(self, store: ImportStore, refused: str) -> None:
        self._store = store
        self._refused = refused

    def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        if import_id == self._refused:
            raise RuntimeError("the store is unwell")
        return self._store.record_dispatch(import_id, workflow_id)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


def _wait_for_the_workflow_to_fail(workflow_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        status = DBOS.get_workflow_status(workflow_id)
        if status is not None and status.status == WorkflowStatusString.ERROR.value:
            return
        time.sleep(0.02)
    raise AssertionError(f"workflow {workflow_id!r} did not end in ERROR")


def test_an_import_whose_workflow_ended_without_an_outcome_is_failed(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    import_steps.fails_to_record = True
    import_steps.release.set()
    DbosImportExecutor(imports).submit_import(import_id)
    workflow_id = imports.get(import_id).workflow_id
    assert workflow_id is not None
    _wait_for_the_workflow_to_fail(workflow_id)
    import_steps.fails_to_record = False

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    failed = imports.get(import_id)
    assert submitted == []
    assert failed.status is ImportStatus.FAILED
    assert failed.outcome is not None
    assert failed.outcome.failure_reason is ImportFailureReason.UNKNOWN
    assert import_steps.recorded == [import_id]


def test_a_cancelled_import_whose_outcome_step_failed_every_attempt_has_its_network_discarded(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    succeeded = _submit_import(imports)
    imports.record_outcome(succeeded, ImportOutcome.build_success(VersionId("v1")))
    import_id = _submit_import(imports)
    import_steps.fails_to_record = True
    DbosImportExecutor(imports).submit_import(import_id)
    assert import_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    imports.mark_cancelled(import_id)
    import_steps.release.set()
    workflow_id = imports.get(import_id).workflow_id
    assert workflow_id is not None
    _wait_for_the_workflow_to_fail(workflow_id)

    # Act
    discarded = discard_networks_of_cancelled_imports(imports, import_steps)

    # Assert
    assert discarded == [import_id]
    assert import_steps.discarded == [import_id]


def test_a_cancelled_import_whose_workflow_still_runs_is_left_to_its_outcome_step(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    DbosImportExecutor(imports).submit_import(import_id)
    assert import_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    imports.mark_cancelled(import_id)

    # Act
    discarded = discard_networks_of_cancelled_imports(imports, import_steps)

    # Assert
    assert (discarded, import_steps.discarded) == ([], [])


def test_a_cancelled_import_the_sweep_cannot_discard_leaves_the_rest_discarded(
    imports: ImportStore,
) -> None:
    # Arrange
    refused = _submit_import(imports)
    discarded_id = _submit_import(imports)
    imports.mark_cancelled(refused)
    imports.mark_cancelled(discarded_id)
    steps = _RefusingSteps(imports, refused)

    # Act
    discarded = discard_networks_of_cancelled_imports(imports, steps)

    # Assert
    assert (discarded, steps.discarded) == ([discarded_id], [discarded_id])


class _RefusingSteps(ImportSteps):
    def __init__(self, store: ImportStore, refused: str) -> None:
        super().__init__(store)
        self._refused = refused

    def discard_cancelled_network(self, import_id: str) -> None:
        if import_id == self._refused:
            raise RuntimeError("the warehouse is unwell")
        super().discard_cancelled_network(import_id)


def test_an_import_the_sweep_cannot_settle_leaves_the_rest_swept(
    imports: ImportStore, import_steps: ImportSteps
) -> None:
    # Arrange
    refused = _submit_import(imports)
    swept = _submit_import(imports)
    import_steps.release.set()

    # Act
    submitted = submit_stranded_imports(_RefusingStore(imports, refused), import_steps)

    # Assert
    assert submitted == [swept]
    _wait_for_the_outcome(imports, swept)
    assert imports.get(refused).outcome is None


def test_a_job_whose_workflow_another_executor_runs_is_left_alone(
    store: SqliteRunStore,
    runtime_for: Callable[..., DurableRuntime],
    blocking_work: Any,
    workflows_database: Path,
    stored_version: StoredVersionInput,
) -> None:
    # Arrange
    work = blocking_work()
    start_durable_runtime(runtime_for(work))
    try:
        job_id = store.create_job(RUN)
        DbosExecutor(
            store, DurableConfig().retry_policy, DurableConfig().storage_retry_policy
        ).submit_solve(job_id, stored_version, NewVersionTarget(), {})
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
        workflow_id = store.get_job(job_id).workflow_id
        assert workflow_id is not None
        update_workflow_to_another_executor(workflows_database, workflow_id)

        # Act
        stranded = mark_stranded_jobs_failed(store, RecordingCompletion(store))

        # Assert
        assert (stranded, store.get_job(job_id).outcome) == ([], None)
    finally:
        work.release.set()
        stop_durable_runtime()


def test_an_import_whose_workflow_another_executor_runs_is_left_alone(
    imports: ImportStore, import_steps: ImportSteps, workflows_database: Path
) -> None:
    # Arrange
    import_id = _submit_import(imports)
    DbosImportExecutor(imports).submit_import(import_id)
    assert import_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    workflow_id = imports.get(import_id).workflow_id
    assert workflow_id is not None
    update_workflow_to_another_executor(workflows_database, workflow_id)

    # Act
    submitted = submit_stranded_imports(imports, import_steps)

    # Assert
    assert (submitted, imports.get(import_id).workflow_id) == ([], workflow_id)
