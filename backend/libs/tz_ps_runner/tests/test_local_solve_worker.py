from __future__ import annotations

import logging
import pickle
import threading
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import NamedTuple, override

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    NetworkWarehouse,
    ProjectWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    OBJECTIVE,
    ComponentModel,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    Parameter,
    ProjectModel,
    RecordResult,
    Run,
    RunInput,
    RunTarget,
    StoredVersionInput,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import (
    Executor,
    NetworkHandover,
    ObjectStore,
    SolveAttempt,
    SolverDependencies,
    SolveRequest,
    SolveStoppedError,
    SolveTask,
    TransientSolveError,
    build_log_context,
)
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    JobStatus,
    LocalSolveWorker,
    Outcome,
    Runner,
    SolveError,
    SolverRegistry,
    start_solves_in_this_process,
    stop_solves_in_this_process,
)
from tz_ps_runner.solves_in_this_process import (
    add_solve_in_this_process,
    validate_the_solves_are_not_stopping,
)
from tz_ps_testing.solved_handover import write_solved_handover

_TIMEOUT_SECONDS = 60.0
# Long enough for the stop to start its wait before the solve leaves.
_RELEASE_SECONDS = 0.5


class _Solver:
    framework = "faux"

    def __init__(self, behaviour: str) -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return self._behaviour != "unprovisioned"

    def solve(self, request: SolveRequest) -> NetworkHandover:
        if self._behaviour == "infeasible":
            raise SolveError(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "boom":
            raise RuntimeError("solver crashed")
        if self._behaviour == "transient":
            raise TransientSolveError("licence server refused the connection")
        if self._behaviour == "stopped":
            raise SolveStoppedError
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


def _handover_keys_of(store: ObjectStore, job_id: str) -> list[ObjectKey]:
    return list(store.iterate_keys_under(ObjectKey(f"handover/{job_id}")))


def _drive(runner: Runner, job_id: str, network: NetworkRef) -> None:
    attempt = runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1)
    )
    published = runner.worker.publish(job_id, attempt)
    runner.worker.record_outcome(job_id, published)


def _run(runner: Runner, run_id: str, behaviour: str, network: NetworkRef) -> tuple[Outcome, str]:
    runner.solvers.add_solver(_Solver(behaviour))
    job_id = runner.runs.create_job(run_id)
    _drive(runner, job_id, network)
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    return job.outcome, job_id


def test_a_run_whose_network_was_deleted_fails_rather_than_solves(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    runner.networks.delete(NetworkKey(project="acme", name="baseline"))

    outcome, _ = _run(runner, run_id, "ok", stored_network)

    assert outcome.is_success is False
    assert "no longer stored" in (outcome.detail or "")


def test_solve_failure_maps_its_reason(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    outcome, _ = _run(runner, run_id, "infeasible", stored_network)
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    outcome, _ = _run(runner, run_id, "boom", stored_network)
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    outcome, _ = _run(runner, run_id, "unprovisioned", stored_network)
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    job_id = runner.runs.create_job(run_id)
    _drive(runner, job_id, stored_network)
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_a_transient_failure_escapes_the_worker_and_records_no_outcome(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Recording here would make the job terminal and there would be nothing left to
    # retry.
    runner.solvers.add_solver(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        _drive(runner, job_id, stored_network)

    job = runner.runs.get_job(job_id)
    assert job.outcome is None
    assert job.status is not JobStatus.FAILED


def test_a_solve_the_stop_of_its_process_ended_escapes_the_worker_and_records_no_outcome(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Arrange
    runner.solvers.add_solver(_Solver("stopped"))
    job_id = runner.runs.create_job(run_id)

    # Act
    with pytest.raises(SolveStoppedError):
        _drive(runner, job_id, stored_network)

    # Assert
    assert runner.runs.get_job(job_id).outcome is None


class _SolverHeldBeforeItSolves(_Solver):
    """Holds the solve step at the provisioning check, which the worker makes before it
    reaches the solver."""

    def __init__(self) -> None:
        super().__init__("ok")
        self.asked = threading.Event()
        self.release = threading.Event()

    def is_provisioned(self) -> bool:
        self.asked.set()
        self.release.wait(_TIMEOUT_SECONDS)
        return True


@pytest.fixture
def solve_held_before_its_solver(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> Iterator[tuple[_SolverHeldBeforeItSolves, str]]:
    """The held solver and the id of the job whose solve step waits on it."""
    solver = _SolverHeldBeforeItSolves()
    runner.solvers.add_solver(solver)
    job_id = runner.runs.create_job(run_id)
    task = SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
    step = threading.Thread(target=runner.worker.solve, args=(task,), daemon=True)
    step.start()
    assert solver.asked.wait(_TIMEOUT_SECONDS)
    yield solver, job_id
    solver.release.set()
    step.join(_TIMEOUT_SECONDS)
    start_solves_in_this_process()


def test_a_stop_answers_a_solve_that_has_not_reached_its_solver(
    solve_held_before_its_solver: tuple[_SolverHeldBeforeItSolves, str],
) -> None:
    # Arrange
    _, job_id = solve_held_before_its_solver

    # Act
    running = stop_solves_in_this_process(0.0)

    # Assert
    assert running == [job_id]


def test_a_stop_waits_for_a_solve_to_leave_its_step(
    solve_held_before_its_solver: tuple[_SolverHeldBeforeItSolves, str],
) -> None:
    # Arrange
    solver, _ = solve_held_before_its_solver
    threading.Timer(_RELEASE_SECONDS, solver.release.set).start()

    # Act
    running = stop_solves_in_this_process(_TIMEOUT_SECONDS)

    # Assert
    assert running == []


def test_a_solve_that_outlives_the_stop_stays_refused_after_the_next_start() -> None:
    with add_solve_in_this_process("old-job"):
        assert stop_solves_in_this_process(0.0) == ["old-job"]

        start_solves_in_this_process()

        with pytest.raises(SolveStoppedError):
            validate_the_solves_are_not_stopping()

    with add_solve_in_this_process("new-job"):
        validate_the_solves_are_not_stopping()


def test_a_solve_is_refused_while_this_process_stops(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Arrange
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)
    stop_solves_in_this_process(0.0)

    # Act
    try:
        with pytest.raises(SolveStoppedError):
            _drive(runner, job_id, stored_network)
    finally:
        start_solves_in_this_process()

    # Assert
    assert runner.runs.get_job(job_id).status is JobStatus.SUBMITTED


def test_a_malformed_solve_failure_still_reaches_a_terminal_state(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # solve raises only TransientSolveError; every other escape would leave the
    # job in RUNNING for good. A SolveError carrying UNKNOWN with no detail is
    # rejected at construction now, so fake the shape a non-conforming solver could
    # still produce and check the guarantee holds on its own.
    malformed = SolveError(FailureReason.INFEASIBLE, detail="placeholder")
    malformed.reason = FailureReason.UNKNOWN
    malformed.detail = None

    class _Malformed:
        framework = "faux"

        def is_provisioned(self) -> bool:
            return True

        def solve(self, request: SolveRequest) -> NetworkHandover:
            raise malformed

    runner.solvers.add_solver(_Malformed())
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, stored_network)

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR


def test_a_warehouse_that_cannot_write_the_version_is_not_a_solver_error(
    run_against_an_unwritable_warehouse: tuple[Runner, str, NetworkRef],
) -> None:
    """The solve returned, so a full disk must not read as a bad network."""
    runner, run_id, reference = run_against_an_unwritable_warehouse

    outcome, _ = _run(runner, run_id, "ok", reference)

    assert outcome.failure_reason is FailureReason.STORAGE_ERROR
    assert outcome.detail is not None
    assert "no space left on device" in outcome.detail


@pytest.fixture
def run_against_an_unwritable_warehouse(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    run_store: RunStore,
    runner_executor: Executor,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
    tmp_path: Path,
) -> tuple[Runner, str, NetworkRef]:
    """A runner reading a stored network it can never write back, the id of a run
    against the version it read, and the reference that names it."""

    class _UnwritableWarehouse(JsonNetworkWarehouse):
        def update(self, *args: object, **kwargs: object) -> VersionInfo:
            raise OSError("no space left on device")

    projects.create(ProjectModel(name="acme"))
    version = networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
        "create network",
    )
    runner = Runner(
        run_store=run_store,
        networks=_UnwritableWarehouse(tmp_path),
        projects=projects,
        executor=runner_executor,
        handover=HandoverSpace(handover_store, handover_writer),
    )
    reference = NetworkRef(project="acme", name="baseline", version_id=version.version_id)
    return (
        runner,
        run_store.submit(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=reference),
                target=NewVersionTarget(),
            )
        ).run_id,
        reference,
    )


def test_a_handover_the_warehouse_refused_is_deleted_with_the_rest(
    run_against_an_unwritable_warehouse: tuple[Runner, str, NetworkRef],
    handover_store: ObjectStore,
) -> None:
    runner, run_id, reference = run_against_an_unwritable_warehouse
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, reference)

    assert _handover_keys_of(handover_store, job_id) == []


def test_a_store_that_cannot_record_does_not_kill_the_caller(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    unreachable_run_store: RunStore,
    runner_executor: Executor,
    stored_network: NetworkRef,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
) -> None:
    runner = Runner(
        run_store=unreachable_run_store,
        networks=networks,
        projects=projects,
        executor=runner_executor,
        handover=HandoverSpace(handover_store, handover_writer),
    )
    run_id = unreachable_run_store.submit(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=stored_network),
            target=NewVersionTarget(),
        )
    ).run_id
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, stored_network)  # must not raise


def test_marking_the_job_running_through_a_broken_store_is_a_storage_error(
    runner: Runner, run_id: str, stored_network: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Not an OSError: a git subprocess, DuckDB and SQLAlchemy each raise a type of their
    # own, and every one of them happens before the solver runs.
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(_job_id: str) -> JobStatus:
        raise RuntimeError("the job table is gone")

    monkeypatch.setattr(runner, "mark_running", _refuse)
    _drive(runner, job_id, stored_network)

    outcome = runner.runs.get_job(job_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.STORAGE_ERROR


def test_reading_the_run_before_the_solve_through_a_broken_store_is_a_storage_error(
    runner: Runner, run_id: str, stored_network: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    # get_run_of_job names the solve, so it is read before the request reaches the solver.
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)
    calls = {"count": 0}
    read = runner.get_run_of_job

    def _refuse_the_first(job: str) -> Run:
        calls["count"] += 1
        if calls["count"] == 1:
            raise RuntimeError("the run table is gone")
        return read(job)

    monkeypatch.setattr(runner, "get_run_of_job", _refuse_the_first)
    _drive(runner, job_id, stored_network)

    outcome = runner.runs.get_job(job_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.STORAGE_ERROR


def test_a_storage_failure_logs_one_error_with_its_traceback(
    runner: Runner,
    run_id: str,
    stored_network: NetworkRef,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(*_args: object, **_kwargs: object) -> NetworkRecord:
        raise OSError("the disk is gone")

    monkeypatch.setattr(runner.networks, "get_record", _refuse)

    # Act
    with caplog.at_level(logging.DEBUG, logger="tz_ps_runner.worker"):
        attempt = runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
        )

    # Assert
    assert attempt.outcome.failure_reason is FailureReason.STORAGE_ERROR
    errors = [record for record in caplog.records if record.levelno >= logging.ERROR]
    assert [record.name for record in errors] == ["tz_ps_runner.worker"]
    assert errors[0].exc_info is not None


def test_a_solve_error_logs_one_info_with_its_reason_and_detail(
    runner: Runner,
    run_id: str,
    stored_network: NetworkRef,
    caplog: pytest.LogCaptureFixture,
) -> None:
    runner.solvers.add_solver(_Solver("infeasible"))
    job_id = runner.runs.create_job(run_id)

    # Act
    with caplog.at_level(logging.DEBUG, logger="tz_ps_runner.worker"):
        runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
        )

    # Assert
    records = [
        record
        for record in caplog.records
        if record.name == "tz_ps_runner.worker" and " started on " not in record.getMessage()
    ]
    assert [record.levelno for record in records] == [logging.INFO]
    message = records[0].getMessage()
    assert job_id in message
    assert FailureReason.INFEASIBLE.value in message
    assert "no feasible dispatch" in message


class _LogContexts(logging.Handler):
    """What the conductor's context filter would put on each record."""

    def __init__(self) -> None:
        super().__init__()
        self.contexts: list[dict[str, str]] = []

    @override
    def emit(self, record: logging.LogRecord) -> None:
        self.contexts.append(build_log_context())


@pytest.fixture
def worker_log_contexts() -> Iterator[_LogContexts]:
    logger = logging.getLogger("tz_ps_runner.worker")
    level = logger.level
    handler = _LogContexts()
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    yield handler
    logger.removeHandler(handler)
    logger.setLevel(level)


def test_a_record_from_a_solve_names_the_run_and_job_of_its_attempt(
    runner: Runner, run_id: str, stored_network: NetworkRef, worker_log_contexts: _LogContexts
) -> None:
    # Arrange
    runner.solvers.add_solver(_Solver("infeasible"))
    job_id = runner.runs.create_job(run_id)

    # Act
    runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
    )

    # Assert
    assert worker_log_contexts.contexts
    assert all(
        context == {"run": run_id, "job": job_id} for context in worker_log_contexts.contexts
    )


def test_a_record_from_a_publish_names_the_run_and_job_of_its_attempt(
    run_against_an_unwritable_warehouse: tuple[Runner, str, NetworkRef],
    worker_log_contexts: _LogContexts,
) -> None:
    # Arrange
    runner, run_id, reference = run_against_an_unwritable_warehouse
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)
    attempt = runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=reference), NewVersionTarget(), {}, 1)
    )
    worker_log_contexts.contexts.clear()

    # Act
    runner.worker.publish(job_id, attempt)

    # Assert
    assert worker_log_contexts.contexts == [{"run": run_id, "job": job_id}]


def test_a_publish_for_a_stored_version_into_a_handover_logs_why_it_writes_no_version(
    runner: Runner,
    run_store: RunStore,
    stored_network: NetworkRef,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    request = RunRequest(
        method="optimize", input=StoredVersionInput(network=stored_network), target=_HANDOVER_TARGET
    )
    job_id = run_store.submit(request).job_id

    # Act
    with caplog.at_level(logging.INFO, logger="tz_ps_runner.worker"):
        runner.worker.publish(job_id, SolveAttempt(Outcome.build_success()))

    # Assert
    records = [record for record in caplog.records if record.name == "tz_ps_runner.worker"]
    assert [(record.levelno, record.getMessage()) for record in records] == [
        (
            logging.INFO,
            f"job {job_id!r} wrote no version: its run does not solve a stored version "
            "into a new version",
        )
    ]


def test_a_record_from_recording_an_outcome_names_the_run_and_job_of_its_attempt(
    runner: Runner,
    run_id: str,
    stored_network: NetworkRef,
    monkeypatch: pytest.MonkeyPatch,
    worker_log_contexts: _LogContexts,
) -> None:
    # Arrange
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)
    published = runner.worker.publish(
        job_id,
        runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
        ),
    )

    def _refuse(*_args: object, **_kwargs: object) -> RecordResult:
        raise OSError("database is locked")

    monkeypatch.setattr(runner, "record_outcome", _refuse)
    worker_log_contexts.contexts.clear()

    # Act
    runner.worker.record_outcome(job_id, published)

    # Assert
    assert worker_log_contexts.contexts == [{"run": run_id, "job": job_id}]


def test_a_solver_is_asked_with_the_run_and_job_of_its_attempt(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Arrange
    asked: list[Mapping[str, str]] = []

    class _AskedSolver(_Solver):
        def solve(self, request: SolveRequest) -> NetworkHandover:
            asked.append(request.log_context)
            return super().solve(request)

    runner.solvers.add_solver(_AskedSolver("ok"))
    job_id = runner.runs.create_job(run_id)

    # Act
    runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
    )

    # Assert
    assert asked == [{"run": run_id, "job": job_id}]


def test_a_lifecycle_read_that_fails_is_recorded_rather_than_stranding_the_job(
    runner: Runner, run_id: str, stored_network: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(_job_id: str) -> Run:
        raise OSError("database is locked")

    monkeypatch.setattr(runner, "get_run_of_job", _refuse)
    _drive(runner, job_id, stored_network)

    outcome = runner.runs.get_job(job_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.STORAGE_ERROR


def test_a_measurement_read_that_fails_costs_the_measurements_not_the_outcome(
    runner: Runner, run_id: str, stored_network: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    runner.solvers.add_solver(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)
    attempt = runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
    )
    published = runner.worker.publish(job_id, attempt)

    def _refuse(*_args: object, **_kwargs: object) -> NetworkRecord:
        raise OSError("disk unavailable")

    monkeypatch.setattr(runner.networks, "get_record", _refuse)

    # Act
    runner.worker.record_outcome(job_id, published)

    # Assert
    run = runner.runs.get(run_id)
    assert runner.runs.get_job(job_id).status is JobStatus.SUCCEEDED
    assert (run.objective, run.solve_seconds) == (None, None)


_KEY = NetworkKey(project="acme", name="baseline")


class _EmptySolver:
    """Reports nothing but an objective, which is all a version needs to be visible."""

    framework = "pypsa"

    def __init__(self) -> None:
        self.solved = 0

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.solved += 1
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1234.5})


def _solving_runner(
    run_store: DurableRunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
) -> Runner:
    solvers = SolverRegistry(SolverDependencies(object_store=handover_store))
    solvers.add_solver(_EmptySolver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(handover_store, handover_writer),
    )
    executor.bind(runner.worker)
    return runner


class _InlineExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        published = self._worker.publish(job_id, attempt)
        self._worker.record_outcome(job_id, published)


class TestTheRunAuthorsAVersion:
    def _stored_network(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> VersionInfo:
        projects.create(ProjectModel(name="acme"))
        return networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="pypsa"),
            "create network",
        )

    def test_a_run_whose_network_went_missing_authors_nothing(
        self,
        run_store: DurableRunStore,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> None:
        runner = _solving_runner(run_store, networks, projects, handover_store, handover_writer)
        reference = NetworkRef(project="acme", name="ghost", version_id=VersionId("v1"))

        run_id = runner.solve(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=reference),
                target=NewVersionTarget(),
            )
        )

        assert runner.get_run(run_id).output_version_id is None


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


_HANDOVER_INPUT = HandoverInput(framework="pypsa", keys=_build_keys("workflow-run/run-7/load"))

_HANDOVER_TARGET = HandoverTarget(keys=_build_keys("workflow-run/run-7/solve"))


def _build_mismatched_request(kinds: str, stored: NetworkRef) -> RunRequest:
    stored_input = StoredVersionInput(network=stored)
    return {
        "handover into a new version": RunRequest(
            method="optimize", input=_HANDOVER_INPUT, target=NewVersionTarget()
        ),
        "stored version into a handover": RunRequest(
            method="optimize", input=stored_input, target=_HANDOVER_TARGET
        ),
    }[kinds]


class _RefusedRun(NamedTuple):
    runner: Runner
    run_id: str
    version_before: VersionId


@pytest.mark.parametrize("kinds", ["handover into a new version", "stored version into a handover"])
class TestARecordedRunWhoseTargetDoesNotMatchItsInputFails:
    """``Runner.solve`` refuses such a run, so only a run recorded another way reaches the
    worker."""

    @pytest.fixture
    def refused(
        self,
        kinds: str,
        run_store: DurableRunStore,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> _RefusedRun:
        projects.create(ProjectModel(name="acme"))
        first = networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="pypsa"),
            "create network",
        )
        stored = NetworkRef(project="acme", name="baseline", version_id=first.version_id)
        runner = _solving_runner(run_store, networks, projects, handover_store, handover_writer)
        request = _build_mismatched_request(kinds, stored)
        submission = run_store.submit(request)
        runner.executor.submit_solve(
            submission.job_id, request.input, request.target, request.solve_params
        )
        return _RefusedRun(runner, submission.run_id, first.version_id)

    def test_the_run_fails_as_invalid(self, refused: _RefusedRun) -> None:
        outcome = refused.runner.find_outcome(refused.run_id)

        assert outcome is not None
        assert outcome.failure_reason is FailureReason.INVALID

    def test_no_solver_takes_the_run_and_it_never_starts(self, refused: _RefusedRun) -> None:
        solver = refused.runner.solvers.get_solver("pypsa")

        assert isinstance(solver, _EmptySolver)
        assert solver.solved == 0
        assert refused.runner.get_latest_job(refused.run_id).started_at is None

    def test_the_run_writes_no_version(
        self, refused: _RefusedRun, networks: NetworkWarehouse
    ) -> None:
        # A NON_VERSIONED write keeps one version but gives it a new id.
        current = networks.get_record(_KEY).version.version_id

        assert current == refused.version_before
        assert refused.runner.get_run(refused.run_id).output_version_id is None


class TestARecordedAttemptDoesNotGrowWithTheNetwork:
    """A DBOS step's return value is written into the system database, so a year of
    hourly input values must not travel with it."""

    _SMALL = 8

    _LARGE = 8_000

    def _pinned(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse, name: str, timesteps: int
    ) -> NetworkRef:
        if not projects.exists("acme"):
            projects.create(ProjectModel(name="acme"))
        version = networks.add(self._network_of(name, timesteps), "create network")
        return NetworkRef(project="acme", name=name, version_id=version.version_id)

    def _network_of(self, name: str, timesteps: int) -> NetworkModel:
        network = NetworkModel(
            project_name="acme",
            name=name,
            framework_name="faux",
            timesteps=tuple(f"t{index}" for index in range(timesteps)),
        )
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(timesteps))),
            capable=frozenset({"p_max_pu"}),
        )
        return network

    def _attempt_at(self, runner: Runner, network: NetworkRef) -> SolveAttempt:
        run_id = runner.runs.submit(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=network),
                target=NewVersionTarget(),
            )
        ).run_id
        job_id = runner.runs.create_job(run_id)
        return runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1)
        )

    def test_a_thousandfold_larger_input_records_the_same_size(
        self, runner: Runner, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        runner.solvers.add_solver(_Solver("ok"))

        small = self._attempt_at(runner, self._pinned(networks, projects, "small", self._SMALL))
        large = self._attempt_at(runner, self._pinned(networks, projects, "large", self._LARGE))

        # Without this a failure at both sizes would record two equally small values.
        assert (small.outcome.is_success, large.outcome.is_success) == (True, True)
        assert len(pickle.dumps(small)) == len(pickle.dumps(large))

    def test_the_two_networks_really_differ_by_three_orders_of_magnitude(self) -> None:
        """Guards the test above, which two empty networks would also satisfy."""
        small = len(pickle.dumps(self._network_of("small", self._SMALL)))
        large = len(pickle.dumps(self._network_of("large", self._LARGE)))

        assert large > 100 * small
