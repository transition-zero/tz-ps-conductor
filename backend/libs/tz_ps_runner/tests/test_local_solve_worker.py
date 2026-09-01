"""LocalSolveWorker.run: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_models import (
    OBJECTIVE,
    NetworkModel,
    NetworkRef,
    ProjectModel,
    Run,
    RunAttribute,
    RunResult,
    VersionInfo,
)
from tz_ps_ports import Executor, SolveRequest, TransientSolveError
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    JobStatus,
    Outcome,
    Runner,
    SolveFailure,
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
    """Writes to the handover it was given, as a solver holding bulk series does."""

    def solve(self, request: SolveRequest) -> RunResult:
        request.destination.location.mkdir(parents=True, exist_ok=True)
        (request.destination.location / "solved.parquet").write_bytes(b"")
        return super().solve(request)


def _handover_of(root: Path, job_id: str) -> Path:
    return HandoverSpace.under(root / "handover").destination_for(job_id).location


def _run(runner: Runner, run_id: str, behaviour: str) -> tuple[Outcome, str]:
    runner.solvers.register(_Solver(behaviour))
    job_id = runner.runs.create_job(run_id)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    return job.outcome, job_id


def test_a_solve_of_an_unstored_network_still_succeeds(runner: Runner, run_id: str) -> None:
    """This run names no stored network, so there is no version to author. The solve
    still succeeds: having nowhere to write is a fact about the warehouse, not a fault
    in the model."""
    outcome, _ = _run(runner, run_id, "ok")

    assert outcome.is_success is True
    assert runner.runs.get(run_id).output_version_id is None


def test_a_solve_that_can_never_be_published_drops_its_handover(
    runner: Runner, run_id: str, tmp_path: Path
) -> None:
    """This run names no stored network, so no later publish could take these series.
    Keeping them would leave a solve's whole result set under the storage root."""
    runner.solvers.register(_WritingSolver("ok"))
    job_id = runner.runs.create_job(run_id)

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    assert not _handover_of(tmp_path, job_id).exists()


def test_solve_failure_maps_its_reason(runner: Runner, run_id: str) -> None:
    outcome, _ = _run(runner, run_id, "infeasible")
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error(runner: Runner, run_id: str) -> None:
    outcome, _ = _run(runner, run_id, "boom")
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly(runner: Runner, run_id: str) -> None:
    outcome, _ = _run(runner, run_id, "unprovisioned")
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found(runner: Runner, run_id: str) -> None:
    job_id = runner.runs.create_job(run_id)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="unregistered"), {})
    job = runner.runs.get_job(job_id)
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_a_transient_failure_escapes_the_worker(runner: Runner, run_id: str) -> None:
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})


def test_a_transient_failure_records_no_outcome(runner: Runner, run_id: str) -> None:
    # Recording here would make the job terminal and there would be nothing left to
    # retry.
    runner.solvers.register(_Solver("transient"))
    job_id = runner.runs.create_job(run_id)

    with pytest.raises(TransientSolveError):
        runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    job = runner.runs.get_job(job_id)
    assert job.outcome is None
    assert job.status is not JobStatus.FAILED


def test_a_malformed_solve_failure_still_reaches_a_terminal_state(
    runner: Runner, run_id: str
) -> None:
    # worker.run raises only TransientSolveError; every other escape would leave the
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

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR


class _UnwritableWarehouse(JsonNetworkWarehouse):
    """A warehouse whose disk is full at the moment the version is written."""

    def add_run_version(self, *args: object, **kwargs: object) -> VersionInfo:
        raise OSError("no space left on device")


@pytest.fixture
def run_against_an_unwritable_warehouse(
    networks: JsonNetworkWarehouse, run_store: RunStore, runner_executor: Executor, tmp_path: Path
) -> tuple[Runner, str]:
    """A runner reading a stored network it can never write back, and the id of a run
    against the version it read."""
    projects = JsonProjectWarehouse(tmp_path / "warehouse", networks)
    projects.create(ProjectModel(name="acme"))
    version = projects.add_network(_stored_model(), title="create network")
    runner = Runner(
        run_store=run_store,
        networks=_UnwritableWarehouse(tmp_path / "warehouse"),
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    reference = NetworkRef(project="acme", name="baseline", version_id=version.version_id)
    return runner, run_store.submit(RunRequest(network=reference)).run_id


def test_a_warehouse_that_cannot_write_the_version_is_not_a_solver_error(
    run_against_an_unwritable_warehouse: tuple[Runner, str],
) -> None:
    """The solve returned, so a full disk must not read as a bad network."""
    runner, run_id = run_against_an_unwritable_warehouse

    outcome, _ = _run(runner, run_id, "ok")

    assert outcome.failure_reason is FailureReason.STORAGE_ERROR
    assert outcome.detail is not None
    assert "no space left on device" in outcome.detail


def test_a_handover_a_later_publish_could_take_is_kept(
    run_against_an_unwritable_warehouse: tuple[Runner, str], tmp_path: Path
) -> None:
    """The write failed, not the solve, so a fixed bug can publish this work rather
    than solve it again."""
    runner, run_id = run_against_an_unwritable_warehouse
    runner.solvers.register(_WritingSolver("ok"))
    job_id = runner.runs.create_job(run_id)

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    assert _handover_of(tmp_path, job_id).exists()


def test_a_store_that_cannot_record_does_not_kill_the_caller(
    networks: NetworkWarehouse,
    unreachable_run_store: RunStore,
    runner_executor: Executor,
    tmp_path: Path,
) -> None:
    runner = Runner(
        run_store=unreachable_run_store,
        networks=networks,
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    run_id = unreachable_run_store.submit(RunRequest()).run_id
    runner.solvers.register(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})  # must not raise


def test_a_lifecycle_read_that_fails_is_recorded_rather_than_stranding_the_job(
    runner: Runner, run_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``_author`` reads the run before it writes anything. An escape there would leave
    mark_running as the job's last recorded state, and nothing but the start-up sweep
    would ever move it."""
    runner.solvers.register(_Solver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(_job_id: str) -> Run:
        raise OSError("database is locked")

    monkeypatch.setattr(runner, "run_for", _refuse)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    outcome = runner.runs.get_job(job_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.STORAGE_ERROR


def test_a_lifecycle_read_that_fails_keeps_the_handover(
    runner: Runner, run_id: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Nothing was published, so a fixed bug can still publish this work."""
    runner.solvers.register(_WritingSolver("ok"))
    job_id = runner.runs.create_job(run_id)

    def _refuse(_job_id: str) -> Run:
        raise OSError("database is locked")

    monkeypatch.setattr(runner, "run_for", _refuse)
    runner.worker.run(job_id, NetworkModel(name="n", framework_name="faux"), {})

    assert _handover_of(tmp_path, job_id).exists()


def _stored_model() -> NetworkModel:
    return NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
