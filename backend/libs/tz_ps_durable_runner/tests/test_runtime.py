from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from typing import Any, cast

import pytest
from dbos import DBOS
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import (
    APPLICATION_VERSION,
    DbosExecutor,
    DurableConfig,
    SystemDatabaseMismatchError,
    build_workflows_url,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_durable_runner import runtime as durable_runtime
from tz_ps_durable_runner.errors import ImportStepsNotBoundError
from tz_ps_durable_runner.runtime import (
    IMPORT_QUEUE_NAME,
    QUEUE_NAME,
    find_solve_queue,
    import_durably,
    submit_workflow_run,
)
from tz_ps_durable_runner.takeover import TakeOverLoop
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportStatus,
    NewVersionTarget,
    RecordResult,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import StepRecorder, WorkflowRuns
from tz_ps_testing.dbos_tables import list_dbos_workflow_names
from tz_ps_testing.postgresql import create_test_database

IMPORT_QUEUE_POLL_SECONDS = 0.1

_TIMEOUT_SECONDS = 30.0

# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class DiscardedDispatches(SqliteRunStore):
    """Nothing here reconciles, so the dispatch log is not read back."""

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        return RecordResult.APPLIED


def test_launching_twice_is_harmless(runtime_for: Any, recording_work: WorkFactory) -> None:
    start_durable_runtime(runtime_for(recording_work()))
    try:
        start_durable_runtime(runtime_for(recording_work()))
    finally:
        stop_durable_runtime()


def test_a_second_launch_rebinds_the_worker(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    stale = recording_work()
    start_durable_runtime(runtime_for(stale))
    rebuilt = recording_work()

    start_durable_runtime(runtime_for(rebuilt))
    try:
        DbosExecutor(
            DiscardedDispatches(jobs_url),
            DurableConfig().retry_policy,
            DurableConfig().storage_retry_policy,
        ).submit_solve("job-rebind", stored_version, NewVersionTarget(), {})
        assert rebuilt.called.wait(timeout=_TIMEOUT_SECONDS)
        assert stale.calls == []
    finally:
        stop_durable_runtime()


def test_a_postgresql_warehouse_holds_the_workflows_in_its_dbos_schema(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
    postgresql_url: str,
    tmp_path: Path,
) -> None:
    # Arrange
    storage = StorageConfig(
        root_path=str(tmp_path),
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
    )
    work = recording_work()
    start_durable_runtime(runtime_for(work, url=build_workflows_url(storage)))
    try:
        # Act
        DbosExecutor(
            DiscardedDispatches(jobs_url),
            DurableConfig().retry_policy,
            DurableConfig().storage_retry_policy,
        ).submit_solve("job-postgresql", stored_version, NewVersionTarget(), {})
        assert work.called.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        stop_durable_runtime()

    # Assert
    assert list_dbos_workflow_names(postgresql_url) == ["solve_durably"]


def test_a_test_database_is_dropped_only_after_the_runtime_on_it_stops(
    runtime_for: Any,
    recording_work: WorkFactory,
    postgresql_server: str,
    tmp_path: Path,
) -> None:
    """A DBOS whose database is dropped under it retries the database for good."""
    # Arrange
    database = create_test_database(postgresql_server)
    storage = StorageConfig(
        root_path=str(tmp_path),
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=next(database)),
    )
    start_durable_runtime(runtime_for(recording_work(), url=build_workflows_url(storage)))
    try:
        # Act
        next(database, None)

        # Assert
        assert durable_runtime._runtime is None
    finally:
        stop_durable_runtime()


def test_relaunching_against_a_different_database_is_refused(
    runtime_for: Any, tmp_path: Path, recording_work: WorkFactory
) -> None:
    start_durable_runtime(runtime_for(recording_work()))
    try:
        with pytest.raises(SystemDatabaseMismatchError):
            start_durable_runtime(
                runtime_for(recording_work(), url=f"sqlite:///{tmp_path / 'elsewhere.sqlite'}")
            )
    finally:
        stop_durable_runtime()


def test_dbos_keeps_no_console_handler_of_its_own_after_launch(
    runtime_for: Any, recording_work: WorkFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    dbos_logger = logging.getLogger("dbos")
    monkeypatch.setattr(dbos_logger, "handlers", [])
    monkeypatch.setattr(dbos_logger, "propagate", True)

    # Act
    start_durable_runtime(runtime_for(recording_work()))
    try:
        handlers = list(dbos_logger.handlers)
    finally:
        stop_durable_runtime()

    # Assert
    assert (handlers, dbos_logger.propagate) == ([], True)


def test_dbos_still_logs_a_workflow_failure_the_runner_did_not_log(
    runtime_for: Any,
    recording_work: WorkFactory,
    dbos_errors: list[logging.LogRecord],
    run_through_dbos: Callable[..., None],
) -> None:
    # Arrange
    start_durable_runtime(runtime_for(recording_work()))

    # Act
    try:
        run_through_dbos(import_durably, "import-1")
    finally:
        stop_durable_runtime()

    # Assert
    assert [type(record.exc_info[1]) for record in dbos_errors if record.exc_info] == [
        ImportStepsNotBoundError
    ]


class _StorageTimeoutError(Exception):
    pass


class FailingImportSteps:
    """Raises from the one step it is told to, as a storage timeout would."""

    def __init__(self, failing_step: str) -> None:
        self.failing_step = failing_step
        self.recorded: list[ImportOutcome] = []

    def _raise_if_failing(self, step: str) -> None:
        if step == self.failing_step:
            raise _StorageTimeoutError(step)

    def mark_running(self, import_id: str) -> ImportStatus:
        return ImportStatus.RUNNING

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        self._raise_if_failing("read_staged_file")
        return None

    def mark_saving(self, import_id: str) -> ImportStatus:
        self._raise_if_failing("mark_saving")
        return ImportStatus.RUNNING

    def save_read_network(self, import_id: str) -> ImportOutcome:
        self._raise_if_failing("save_read_network")
        return ImportOutcome.build_success(VersionId("v1"))

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        self.recorded.append(outcome)


@pytest.mark.parametrize("failing_step", ["read_staged_file", "mark_saving", "save_read_network"])
def test_a_step_that_raises_after_the_import_runs_records_a_failure(
    runtime_for: Any, recording_work: WorkFactory, failing_step: str
) -> None:
    # Arrange
    steps = FailingImportSteps(failing_step)
    start_durable_runtime(runtime_for(recording_work(), imports=steps))

    # Act
    try:
        DBOS.start_workflow(import_durably, "import-1").get_result()
    finally:
        stop_durable_runtime()

    # Assert
    assert [outcome.failure_reason for outcome in steps.recorded] == [ImportFailureReason.UNKNOWN]


def test_the_queue_takes_its_concurrency_from_the_config(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    start_durable_runtime(runtime_for(recording_work()))
    try:
        queue = find_solve_queue()
        assert queue is not None
        assert queue.name == QUEUE_NAME
        # Not None, which is what an unconfigured queue would carry.
        assert queue.worker_concurrency == DurableConfig().worker_concurrency
    finally:
        stop_durable_runtime()


def test_a_later_start_takes_its_own_concurrency(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    start_durable_runtime(runtime_for(recording_work()))
    stop_durable_runtime()

    later = DurableConfig(worker_concurrency=3)
    start_durable_runtime(runtime_for(recording_work(), config=later))
    try:
        queue = find_solve_queue()
        assert queue is not None
        assert queue.worker_concurrency == later.worker_concurrency
    finally:
        stop_durable_runtime()


def test_the_import_queue_takes_its_own_concurrency(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Arrange
    config = DurableConfig(worker_concurrency=1, import_concurrency=3)

    # Act
    start_durable_runtime(runtime_for(recording_work(), config=config))

    # Assert
    try:
        import_queue = DBOS.retrieve_queue(IMPORT_QUEUE_NAME)
        assert import_queue is not None
        assert import_queue.worker_concurrency == 3
        solve_queue = find_solve_queue()
        assert solve_queue is not None
        assert solve_queue.worker_concurrency == 1
    finally:
        stop_durable_runtime()


def test_the_application_version_is_pinned(runtime_for: Any, recording_work: WorkFactory) -> None:
    # Left derived it is a hash of the workflow source, so any edit would strand every
    # in-flight job.
    start_durable_runtime(runtime_for(recording_work()))
    try:
        assert DBOS.application_version == APPLICATION_VERSION
    finally:
        stop_durable_runtime()


def test_a_failed_queue_registration_leaves_nothing_launched(
    runtime_for: Any, recording_work: WorkFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise RuntimeError("queue owned by another application")

    monkeypatch.setattr(DBOS, "register_queue", refuse)
    with pytest.raises(RuntimeError):
        start_durable_runtime(runtime_for(recording_work()))
    assert find_solve_queue() is None

    monkeypatch.undo()
    start_durable_runtime(runtime_for(recording_work()))
    try:
        assert find_solve_queue() is not None
    finally:
        stop_durable_runtime()


def test_each_launch_has_an_executor_id_of_its_own(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Act
    start_durable_runtime(runtime_for(recording_work()))
    first = DBOS.executor_id
    stop_durable_runtime()
    start_durable_runtime(runtime_for(recording_work()))
    second = DBOS.executor_id
    stop_durable_runtime()

    # Assert
    assert len({first, second, "local"}) == 3


def test_a_launched_runtime_beats_in_the_jobs_database(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Arrange
    quick = DurableConfig(heartbeat_seconds=0.05, takeover_seconds=1.0)
    runtime = runtime_for(recording_work(), config=quick)
    start_durable_runtime(runtime)
    try:
        launched = time.time()

        # Act
        deadline = launched + _TIMEOUT_SECONDS
        while runtime.heartbeats.list_live_executor_ids(since=launched + 0.2) == []:
            assert time.time() < deadline, "no beat after the launch"
            time.sleep(0.05)

        # Assert
        assert runtime.heartbeats.list_live_executor_ids(since=launched) == [DBOS.executor_id]
    finally:
        stop_durable_runtime()


class _Mark:
    def __init__(self, unstopped_executor_id: str | None) -> None:
        self._unstopped_executor_id = unstopped_executor_id
        self.written: list[str] = []

    def find_unstopped_executor_id(self) -> str | None:
        return self._unstopped_executor_id

    def write_executor_id(self, executor_id: str) -> None:
        self.written.append(executor_id)


def test_a_start_discards_the_beat_of_the_executor_that_ended_without_its_stop(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Arrange
    runtime = runtime_for(recording_work(), executor_mark=_Mark("killed"))
    runtime.heartbeats.record_beat("killed", time.time())
    runtime.heartbeats.record_beat("another-process", time.time())

    # Act
    start_durable_runtime(runtime)

    # Assert
    try:
        assert sorted(runtime.heartbeats.list_live_executor_ids(since=0.0)) == sorted(
            ["another-process", DBOS.executor_id]
        )
    finally:
        stop_durable_runtime()


def test_a_start_writes_its_executor_to_the_mark(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Arrange
    mark = _Mark(None)

    # Act
    start_durable_runtime(runtime_for(recording_work(), executor_mark=mark))

    # Assert
    try:
        assert mark.written == [DBOS.executor_id]
    finally:
        stop_durable_runtime()


def test_a_stop_ends_the_solves_after_the_take_over_and_before_the_beat_goes(
    runtime_for: Any, recording_work: WorkFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    calls: list[str] = []
    stop_the_take_over = TakeOverLoop.stop

    def record_the_take_over_stop(loop: TakeOverLoop) -> None:
        calls.append("take-over")
        stop_the_take_over(loop)

    monkeypatch.setattr(TakeOverLoop, "stop", record_the_take_over_stop)
    runtime = runtime_for(recording_work())

    def record_the_solves_stop() -> None:
        is_beating = DBOS.executor_id in runtime.heartbeats.list_live_executor_ids(since=0.0)
        calls.append(f"solves, beating={is_beating}")

    start_durable_runtime(replace(runtime, stop_the_solves=record_the_solves_stop))

    # Act
    stop_durable_runtime()

    # Assert
    assert calls == ["take-over", "solves, beating=True"]


class _BlockingImportSteps:
    """Holds the import inside one step, so a stop runs while work of this process that is
    not a workflow run still runs."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self.left = threading.Event()

    def mark_running(self, import_id: str) -> ImportStatus:
        return ImportStatus.RUNNING

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        self.left.set()
        return None

    def mark_saving(self, import_id: str) -> ImportStatus:
        return ImportStatus.RUNNING

    def save_read_network(self, import_id: str) -> ImportOutcome:
        return ImportOutcome.build_success(VersionId("v1"))

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        return None


def test_a_stop_keeps_its_beat_while_other_work_of_this_process_runs(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    """A take-over reaches every workflow of an executor whose beat has gone, and the stop
    ends no import, so the beat is what stops a second process importing the same file."""
    # Arrange
    steps = _BlockingImportSteps()
    runtime = runtime_for(recording_work(), imports=steps)
    start_durable_runtime(runtime)
    DBOS.start_workflow(import_durably, "import-1")
    assert steps.started.wait(timeout=_TIMEOUT_SECONDS)

    # Act
    stop_durable_runtime()

    # Assert
    assert runtime.heartbeats.list_live_executor_ids(since=0.0) != []
    steps.release.set()
    assert steps.left.wait(timeout=_TIMEOUT_SECONDS)


class _BlockingWorkflowRuns:
    """Holds the run inside the engine, so a stop runs while a workflow run of this process
    still runs."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self.left = threading.Event()

    def run(self, run_id: str, recorder: StepRecorder) -> None:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        self.left.set()

    def stop_runs(self, timeout_seconds: float) -> list[str]:
        return []

    def start_runs(self) -> None:
        return None

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        return []

    def find_missing_step_package(self, run_id: str) -> str | None:
        return None


def test_a_stop_after_a_rebind_without_an_engine_keeps_its_beat_while_a_run_runs(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    """A rebind leaves the earlier engine's run running here, and the stop of the runs asks
    no engine, so the beat is what stops a second process taking that run over."""
    # Arrange
    runs = _BlockingWorkflowRuns()
    without_an_engine = runtime_for(recording_work())
    start_durable_runtime(replace(without_an_engine, workflow_runs=cast(WorkflowRuns, runs)))
    submit_workflow_run("run-1")
    assert runs.started.wait(timeout=_TIMEOUT_SECONDS)
    start_durable_runtime(without_an_engine)

    # Act
    stop_durable_runtime()

    # Assert
    assert without_an_engine.heartbeats.list_live_executor_ids(since=0.0) != []
    runs.release.set()
    assert runs.left.wait(timeout=_TIMEOUT_SECONDS)


def test_the_import_queue_is_checked_ten_times_a_second(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    # Arrange
    start_durable_runtime(runtime_for(recording_work()))
    try:
        # Act
        queue = DBOS.retrieve_queue(IMPORT_QUEUE_NAME)

        # Assert
        assert queue is not None
        assert queue.polling_interval_sec == IMPORT_QUEUE_POLL_SECONDS
    finally:
        stop_durable_runtime()
