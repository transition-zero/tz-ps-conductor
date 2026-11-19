"""``export_durably`` and the sweep of the exports that no workflow will run."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from dbos import DBOS, SetEnqueueOptions, SetWorkflowID, WorkflowStatusString
from tz_ps_datawarehouse import ExportStore, StorageConfig, build_export_store
from tz_ps_durable_runner import (
    DbosExportExecutor,
    DurableRuntime,
    start_durable_runtime,
    stop_durable_runtime,
    submit_stranded_exports,
)
from tz_ps_durable_runner.errors import ExportStepsNotBoundError
from tz_ps_durable_runner.runtime import EXPORT_QUEUE_NAME, export_durably
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    ExportRequest,
    ExportStatus,
    NetworkExport,
    ObjectKey,
    VersionId,
)

_TIMEOUT_SECONDS = 30.0
_OLDER_VERSION = "0"
_FILE_KEY = ObjectKey("exports/e/file")


class ExportSteps:
    """Blocks in the write step until released, so a test can look at a live workflow."""

    def __init__(self, store: ExportStore) -> None:
        self._store = store
        self.written: list[str] = []
        self.recorded: list[str] = []
        self.fails = False
        self.stops_for_a_cancel = False
        self.started = threading.Event()
        self.release = threading.Event()

    def mark_running(self, export_id: str) -> ExportStatus:
        return self._store.mark_running(export_id)

    def write_export_file(self, export_id: str) -> ExportOutcome | None:
        self.written.append(export_id)
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        if self.fails:
            raise RuntimeError("the write step broke")
        if self.stops_for_a_cancel:
            return None
        return ExportOutcome.build_success(_FILE_KEY)

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        self.recorded.append(export_id)
        self._store.record_outcome(export_id, outcome)


@pytest.fixture
def exports(tmp_path: Path) -> ExportStore:
    return build_export_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def export_steps(
    exports: ExportStore, runtime_for: Callable[..., DurableRuntime], recording_work: Any
) -> Iterator[ExportSteps]:
    steps = ExportSteps(exports)
    start_durable_runtime(replace(runtime_for(recording_work()), exports=steps))
    yield steps
    steps.release.set()
    stop_durable_runtime()


def _submit_export(store: ExportStore) -> str:
    request = ExportRequest(
        project="acme",
        name="iberia",
        version_id=VersionId("v1"),
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name="iberia.nc",
    )
    return store.submit(request).export_id


def _wait_for_the_outcome(store: ExportStore, export_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while store.get(export_id).outcome is None and time.monotonic() < deadline:
        time.sleep(0.02)
    assert store.get(export_id).outcome is not None, f"export {export_id!r} has no outcome"


def _wait_for_the_workflow_to_succeed(workflow_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        status = DBOS.get_workflow_status(workflow_id)
        if status is not None and status.status == WorkflowStatusString.SUCCESS.value:
            return
        time.sleep(0.02)
    raise AssertionError(f"workflow {workflow_id!r} did not end in SUCCESS")


def _wait_for_the_workflow_to_fail(workflow_id: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        status = DBOS.get_workflow_status(workflow_id)
        if status is not None and status.status == WorkflowStatusString.ERROR.value:
            return
        time.sleep(0.02)
    raise AssertionError(f"workflow {workflow_id!r} did not end in ERROR")


def test_a_submitted_export_runs_each_step_and_records_its_file(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    export_steps.release.set()

    # Act
    DbosExportExecutor(exports).submit_export(export_id)

    # Assert
    _wait_for_the_outcome(exports, export_id)
    exported = exports.get(export_id)
    assert exported.status is ExportStatus.SUCCEEDED
    assert exported.outcome == ExportOutcome.build_success(_FILE_KEY)
    assert exported.started_at is not None and exported.workflow_id is not None
    assert (export_steps.written, export_steps.recorded) == ([export_id], [export_id])


def test_an_export_cancelled_before_it_starts_writes_nothing(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    exports.mark_cancelled(export_id)
    export_steps.release.set()

    # Act
    DbosExportExecutor(exports).submit_export(export_id)

    # Assert
    workflow_id = exports.get(export_id).workflow_id
    assert workflow_id is not None
    _wait_for_the_workflow_to_succeed(workflow_id)
    cancelled = exports.get(export_id)
    assert (cancelled.status, cancelled.outcome) == (ExportStatus.CANCELLED, None)
    assert (export_steps.written, export_steps.recorded) == ([], [])


def test_a_write_a_cancel_stopped_records_no_outcome(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    export_steps.stops_for_a_cancel = True
    export_steps.release.set()

    # Act
    DbosExportExecutor(exports).submit_export(export_id)

    # Assert
    workflow_id = exports.get(export_id).workflow_id
    assert workflow_id is not None
    _wait_for_the_workflow_to_succeed(workflow_id)
    assert (export_steps.written, export_steps.recorded) == ([export_id], [])


def test_an_export_waiting_behind_another_is_cancelled_with_its_workflow(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    """One worker takes the export queue, so the second export waits in it."""
    # Arrange
    executor = DbosExportExecutor(exports)
    running = _submit_export(exports)
    executor.submit_export(running)
    assert export_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    waiting = _submit_export(exports)
    executor.submit_export(waiting)
    exports.mark_cancelled(waiting)

    # Act
    executor.cancel_export(waiting)

    # Assert
    workflow_id = exports.get(waiting).workflow_id
    assert workflow_id is not None
    status = DBOS.get_workflow_status(workflow_id)
    assert status is not None and status.status == WorkflowStatusString.CANCELLED.value
    assert export_steps.written == [running]


def test_a_cancelled_export_whose_workflow_already_ran_keeps_it(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    """Only the outcome step deletes the file the write made, so it must still run."""
    # Arrange
    export_id = _submit_export(exports)
    executor = DbosExportExecutor(exports)
    executor.submit_export(export_id)
    assert export_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    exports.mark_cancelled(export_id)

    # Act
    executor.cancel_export(export_id)

    # Assert
    workflow_id = exports.get(export_id).workflow_id
    assert workflow_id is not None
    status = DBOS.get_workflow_status(workflow_id)
    assert status is not None and status.status != WorkflowStatusString.CANCELLED.value
    export_steps.release.set()


def test_the_cancel_of_an_export_nothing_dispatched_does_nothing(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    exports.mark_cancelled(export_id)

    # Act
    DbosExportExecutor(exports).cancel_export(export_id)

    # Assert
    assert exports.get(export_id).status is ExportStatus.CANCELLED


def test_an_export_another_dispatch_holds_is_not_run_again(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    exports.record_dispatch(export_id, "held-elsewhere")
    export_steps.release.set()

    # Act
    DbosExportExecutor(exports).submit_export(export_id)

    # Assert
    assert exports.get(export_id).workflow_id == "held-elsewhere"
    assert export_steps.written == []


def test_an_export_recovered_into_a_runtime_with_no_export_steps_fails(
    runtime_for: Any,
    recording_work: Any,
    dbos_errors: list[logging.LogRecord],
    run_through_dbos: Callable[..., None],
) -> None:
    # Arrange
    start_durable_runtime(runtime_for(recording_work()))

    # Act
    try:
        run_through_dbos(export_durably, "export-1")
    finally:
        stop_durable_runtime()

    # Assert
    assert [type(record.exc_info[1]) for record in dbos_errors if record.exc_info] == [
        ExportStepsNotBoundError
    ]


def test_an_export_nothing_claimed_is_claimed_and_run(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    export_steps.release.set()

    # Act
    submitted = submit_stranded_exports(exports, export_steps)

    # Assert
    assert submitted == [export_id]
    _wait_for_the_outcome(exports, export_id)
    assert exports.get(export_id).status is ExportStatus.SUCCEEDED


def test_an_export_claimed_but_never_enqueued_runs_under_its_claimed_workflow(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    workflow_id = f"{export_id}:00000000"
    exports.record_dispatch(export_id, workflow_id)
    export_steps.release.set()

    # Act
    submitted = submit_stranded_exports(exports, export_steps)

    # Assert
    assert submitted == [export_id]
    _wait_for_the_outcome(exports, export_id)
    assert exports.get(export_id).workflow_id == workflow_id


def test_an_export_whose_workflow_is_running_is_left_alone(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    DbosExportExecutor(exports).submit_export(export_id)
    assert export_steps.started.wait(timeout=_TIMEOUT_SECONDS)
    workflow_id = exports.get(export_id).workflow_id

    # Act
    submitted = submit_stranded_exports(exports, export_steps)

    # Assert
    assert (submitted, exports.get(export_id).workflow_id) == ([], workflow_id)


def test_an_export_whose_workflow_an_older_version_wrote_runs_again_under_a_new_one(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    stranded = f"{export_id}:00000000"
    exports.record_dispatch(export_id, stranded)
    with SetWorkflowID(stranded), SetEnqueueOptions(app_version=_OLDER_VERSION):
        DBOS.enqueue_workflow(EXPORT_QUEUE_NAME, export_durably, export_id)
    export_steps.release.set()

    # Act
    submitted = submit_stranded_exports(exports, export_steps)

    # Assert
    assert submitted == [export_id]
    _wait_for_the_outcome(exports, export_id)
    rerun = exports.get(export_id)
    assert rerun.status is ExportStatus.SUCCEEDED
    assert rerun.workflow_id not in (None, stranded)


class _StaleSnapshotStore:
    """Lists what another sweep listed before it moved the claim."""

    def __init__(self, store: ExportStore, snapshot: list[NetworkExport]) -> None:
        self._store = store
        self._snapshot = snapshot

    def list_pending_dispatches(self) -> list[NetworkExport]:
        return self._snapshot

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


def test_an_export_another_sweep_submitted_again_keeps_its_replacement(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    stranded = f"{export_id}:00000000"
    exports.record_dispatch(export_id, stranded)
    with SetWorkflowID(stranded), SetEnqueueOptions(app_version=_OLDER_VERSION):
        DBOS.enqueue_workflow(EXPORT_QUEUE_NAME, export_durably, export_id)
    snapshot = exports.list_pending_dispatches()
    assert submit_stranded_exports(exports, export_steps) == [export_id]

    # Act
    submitted = submit_stranded_exports(_StaleSnapshotStore(exports, snapshot), export_steps)

    # Assert
    export_steps.release.set()
    _wait_for_the_outcome(exports, export_id)
    assert submitted == []
    assert exports.get(export_id).status is ExportStatus.SUCCEEDED


def test_an_export_whose_workflow_ended_without_an_outcome_is_failed(
    exports: ExportStore, export_steps: ExportSteps
) -> None:
    # Arrange
    export_id = _submit_export(exports)
    export_steps.fails = True
    export_steps.release.set()
    DbosExportExecutor(exports).submit_export(export_id)
    workflow_id = exports.get(export_id).workflow_id
    assert workflow_id is not None
    _wait_for_the_workflow_to_fail(workflow_id)

    # Act
    submitted = submit_stranded_exports(exports, export_steps)

    # Assert
    failed = exports.get(export_id)
    assert submitted == []
    assert failed.outcome is not None
    assert failed.outcome.failure_reason is ExportFailureReason.UNKNOWN
    assert export_steps.recorded == [export_id]
