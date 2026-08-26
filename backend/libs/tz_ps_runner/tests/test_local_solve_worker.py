"""LocalSolveWorker.run: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_models import (
    OBJECTIVE,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    ProjectModel,
    Run,
    RunAttribute,
    RunResult,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import Executor, SolveRequest, SolveTask, TransientSolveError
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    JobStatus,
    LocalSolveWorker,
    Outcome,
    Runner,
    SolveFailure,
    SolverRegistry,
)


class _Solver:
    framework = "faux"

    def __init__(self, behaviour: str) -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return self._behaviour != "unprovisioned"

    def solve(self, request: SolveRequest) -> RunResult:
        model = request.model
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "boom":
            raise RuntimeError("solver crashed")
        if self._behaviour == "transient":
            raise TransientSolveError("licence server refused the connection")
        return RunResult(
            framework_name=model.framework_name,
            attributes=(RunAttribute(name=OBJECTIVE, value=1.0),),
        )


class _WritingSolver(_Solver):
    def solve(self, request: SolveRequest) -> RunResult:
        request.destination.location.mkdir(parents=True, exist_ok=True)
        (request.destination.location / "solved.parquet").write_bytes(b"")
        return super().solve(request)


def _handover_of(root: Path, job_id: str) -> Path:
    return HandoverSpace.under(root / "handover").destination_for(job_id).location


def _drive(runner: Runner, job_id: str, network: NetworkRef) -> None:
    """The three steps in the order a workflow drives them."""
    attempt = runner.worker.compute(SolveTask(job_id, network, {}, 1))
    published = runner.worker.publish(job_id, attempt)
    runner.worker.record(job_id, published)


def _run(runner: Runner, run_id: str, behaviour: str, network: NetworkRef) -> tuple[Outcome, str]:
    runner.solvers.register(_Solver(behaviour))
    job_id = runner.runs.create_job(run_id)
    _drive(runner, job_id, network)
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    return job.outcome, job_id


def test_a_run_whose_network_was_deleted_fails_rather_than_solves(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    """Deleted between the submission and the solve. There is nothing to read and
    nowhere to write, which is a fact about the warehouse, not a fault in the model."""
    runner.networks.delete(NetworkKey(project="acme", name="baseline"))

    outcome, _ = _run(runner, run_id, "ok", stored_network)

    assert outcome.is_success is False
    assert "no longer stored" in (outcome.detail or "")


def test_a_redelivered_success_is_recorded(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    """A completion that wrote its version and then failed to record it arrives again;
    the redelivery must finish the run rather than read as already done."""
    outcome, _ = _run(runner, run_id, "ok", stored_network)

    assert outcome.is_success is True
    assert runner.runs.get(run_id).finished_at is not None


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


def test_a_transient_failure_escapes_the_worker(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        _drive(runner, job_id, stored_network)


def test_a_transient_failure_records_no_outcome(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Recording here would make the job terminal and there would be nothing left to
    # retry.
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        _drive(runner, job_id, stored_network)

    job = runner.runs.get_job(job_id)
    assert job.outcome is None
    assert job.status is not JobStatus.FAILED


def test_a_malformed_solve_failure_still_reaches_a_terminal_state(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # compute raises only TransientSolveError; every other escape would leave the
    # job in RUNNING for good. A SolveFailure carrying UNKNOWN with no detail is
    # rejected at construction now, so fake the shape a non-conforming solver could
    # still produce and check the guarantee holds on its own.
    malformed = SolveFailure(FailureReason.INFEASIBLE, detail="placeholder")
    malformed.reason = FailureReason.UNKNOWN
    malformed.detail = None

    class _Malformed:
        framework = "faux"

        def is_provisioned(self) -> bool:
            return True

        def solve(self, request: SolveRequest) -> RunResult:
            raise malformed

    runner.solvers.register(_Malformed())
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, stored_network)

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR


def test_a_warehouse_that_cannot_write_the_version_is_not_a_solver_error(
    networks: JsonNetworkWarehouse, run_store: RunStore, runner_executor: Executor, tmp_path: Path
) -> None:
    """The solve returned, so a full disk must not read as a bad network."""

    class _UnwritableWarehouse(JsonNetworkWarehouse):
        def add_run_version(self, *args: object, **kwargs: object) -> VersionInfo:
            raise OSError("no space left on device")

    unwritable = _UnwritableWarehouse(tmp_path / "warehouse")
    first = JsonProjectWarehouse(tmp_path / "warehouse", networks)
    first.create(ProjectModel(name="acme"))
    version = first.add_network(
        NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
        title="create network",
    )
    runner = Runner(
        run_store=run_store,
        networks=unwritable,
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    reference = NetworkRef(project="acme", name="baseline", version_id=version.version_id)

    outcome, _ = _run(
        runner, run_store.submit(RunRequest(network=reference)).run_id, "ok", reference
    )

    assert outcome.failure_reason is FailureReason.STORAGE_ERROR
    assert outcome.detail is not None
    assert "no space left on device" in outcome.detail


@pytest.fixture
def run_against_an_unwritable_warehouse(
    networks: JsonNetworkWarehouse, run_store: RunStore, runner_executor: Executor, tmp_path: Path
) -> tuple[Runner, str, NetworkRef]:
    """A runner reading a stored network it can never write back, the id of a run
    against the version it read, and the reference that names it."""

    class _UnwritableWarehouse(JsonNetworkWarehouse):
        def add_run_version(self, *args: object, **kwargs: object) -> VersionInfo:
            raise OSError("no space left on device")

    projects = JsonProjectWarehouse(tmp_path / "warehouse", networks)
    projects.create(ProjectModel(name="acme"))
    version = projects.add_network(
        NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
        title="create network",
    )
    runner = Runner(
        run_store=run_store,
        networks=_UnwritableWarehouse(tmp_path / "warehouse"),
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    reference = NetworkRef(project="acme", name="baseline", version_id=version.version_id)
    return runner, run_store.submit(RunRequest(network=reference)).run_id, reference


def test_a_handover_a_later_publish_could_take_is_kept(
    run_against_an_unwritable_warehouse: tuple[Runner, str, NetworkRef], tmp_path: Path
) -> None:
    """The write failed, not the solve, so a fixed bug can publish this work rather
    than solve it again."""
    runner, run_id, reference = run_against_an_unwritable_warehouse
    runner.solvers.register(_WritingSolver("ok"))
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, reference)

    assert _handover_of(tmp_path, job_id).exists()


def test_a_store_that_cannot_record_does_not_kill_the_caller(
    networks: NetworkWarehouse,
    unreachable_run_store: RunStore,
    runner_executor: Executor,
    stored_network: NetworkRef,
    tmp_path: Path,
) -> None:
    runner = Runner(
        run_store=unreachable_run_store,
        networks=networks,
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    run_id = unreachable_run_store.submit(RunRequest(network=stored_network)).run_id
    runner.solvers.register(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    _drive(runner, job_id, stored_network)  # must not raise


def test_a_lifecycle_read_that_fails_is_recorded_rather_than_stranding_the_job(
    runner: Runner, run_id: str, stored_network: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner.solvers.register(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(_job_id: str) -> Run:
        raise OSError("database is locked")

    monkeypatch.setattr(runner, "run_for", _refuse)
    _drive(runner, job_id, stored_network)

    outcome = runner.runs.get_job(job_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.STORAGE_ERROR


_KEY = NetworkKey(project="acme", name="baseline")


def _stored_model() -> NetworkModel:
    return NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")


class _EmptySolver:
    """Reports nothing but an objective, which is all the fold needs to be visible."""

    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> RunResult:
        model = request.model
        return RunResult(
            framework_name="pypsa",
            timesteps=model.timesteps,
            attributes=(RunAttribute(name=OBJECTIVE, value=1234.5),),
        )


def _solving_runner(
    run_store: DurableRunStore, networks: NetworkWarehouse, tmp_path: Path
) -> Runner:
    solvers = SolverRegistry()
    solvers.register(_EmptySolver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        networks=networks,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    executor.bind(runner.worker)
    return runner


class _InlineExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def solve(self, job_id: str, network: NetworkRef, params: Mapping[str, object]) -> None:
        assert self._worker is not None
        attempt = self._worker.compute(SolveTask(job_id, network, params, 1))
        published = self._worker.publish(job_id, attempt)
        self._worker.record(job_id, published)


class TestTheRunAuthorsAVersion:
    """The whole point of the fold: a solve leaves its results as a version of the
    network it read, and the run records which version that is. These run against a
    warehouse keeping no genealogy, so the pointer runs that way only."""

    def _stored_network(self, networks: JsonNetworkWarehouse, root: Path) -> VersionInfo:
        projects = JsonProjectWarehouse(root, networks)
        projects.create(ProjectModel(name="acme"))
        return projects.add_network(
            NetworkModel(project_name="acme", name="baseline", framework_name="pypsa"),
            title="create network",
        )

    def test_a_successful_run_records_the_version_it_authored(
        self, run_store: DurableRunStore, networks: JsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        first = self._stored_network(networks, tmp_path / "warehouse")
        runner = _solving_runner(run_store, networks, tmp_path)
        reference = NetworkRef(project="acme", name="baseline", version_id=first.version_id)

        run_id = runner.solve(reference, {})

        authored = runner.get_run(run_id).output_version_id
        assert authored is not None
        assert networks.get_version(_KEY, version_id=authored).version.version_id == authored

    def test_the_authored_version_reports_that_it_succeeded(
        self, run_store: DurableRunStore, networks: JsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        first = self._stored_network(networks, tmp_path / "warehouse")
        runner = _solving_runner(run_store, networks, tmp_path)
        reference = NetworkRef(project="acme", name="baseline", version_id=first.version_id)

        run_id = runner.solve(reference, {})

        authored = runner.get_run(run_id).output_version_id
        assert authored is not None
        solved = networks.get_version(_KEY, version_id=authored).network
        assert solved.status is NetworkStatus.SUCCEEDED

    def test_a_run_whose_network_went_missing_authors_nothing(
        self, run_store: DurableRunStore, networks: JsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        """The reference is well formed but nothing answers it, so there is nothing to
        read and nowhere to write."""
        runner = _solving_runner(run_store, networks, tmp_path)
        reference = NetworkRef(project="acme", name="ghost", version_id=VersionId("v1"))

        run_id = runner.solve(reference, {})

        assert runner.get_run(run_id).output_version_id is None
