"""Network.solve() wired to the runner seam."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import Path

import tz_ps_pypsa
from tz_ps_datawarehouse import DuckdbLimits, DurableRunStore
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    RunInput,
    RunTarget,
    StoredVersionInput,
)
from tz_ps_ports import NetworkHandover, ObjectStore, SolverDependencies, SolveRequest
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    JobStatus,
    Runner,
    SolveError,
    SolverRegistry,
)
from tz_ps_runner.solve_run import SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_composer.dependencies import get_warehouse
from tz_ps_composer.network import UNFILED_PROJECT, Network


class _Solver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self, behaviour: str = "ok") -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        if self._behaviour == "infeasible":
            raise SolveError(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.23})


class _RaisingExecutor:
    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        raise RuntimeError("broker unavailable")


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _durable_runner(build: BuildDurableRunner, behaviour: str = "ok") -> Runner:
    # Its own registry: SolverRegistry is first-registration-wins, so a stub added to
    # the shared runner would lose to the discovered PyPSA solver.
    solvers = SolverRegistry(_dependencies())
    solvers.add_solver(_Solver(behaviour))
    return build(solvers)


def _dependencies() -> SolverDependencies:
    """The runner gives a solve its handovers, and each one holds the store the runner
    built, so nothing here reads the store this names."""
    return SolverDependencies(_unused_object_store())


def _unused_object_store() -> ObjectStore:
    return InMemoryObjectStore()


def _settled(job: SolveRun) -> SolveRun:
    """The solve runs on the durable queue, so nothing is terminal until it does."""
    job.runner.build_attempt_completion(job.run_id).future.result(timeout=TIMEOUT_SECONDS)
    return job


def test_solve_without_a_solver_is_a_failed_job_not_an_exception(
    build_durable_runner: BuildDurableRunner,
    register_stub_framework: Callable[[str], Framework],
) -> None:
    # A registered framework with no solver wired, so this exercises resolution failure.
    register_stub_framework("osemosys")
    runner = build_durable_runner(SolverRegistry(_dependencies()))

    job = _settled(Network(name="n", framework="osemosys").solve(runner=runner))

    assert job.get_status() is JobStatus.FAILED
    outcome = job.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_solve_of_a_network_loaded_on_an_unregistered_framework_is_a_failed_job(
    build_durable_runner: BuildDurableRunner,
) -> None:
    network = Network.parse_model(NetworkModel(name="n", framework_name="acme-fw"))
    runner = build_durable_runner(SolverRegistry(_dependencies()))

    job = _settled(network.solve(runner=runner))

    assert job.get_status() is JobStatus.FAILED
    outcome = job.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.NO_SOLVER_FOUND


def test_successful_solve_reads_back_results_through_the_job(
    build_durable_runner: BuildDurableRunner,
) -> None:
    job = _settled(_network().solve(runner=_durable_runner(build_durable_runner)))

    assert job.get_status() is JobStatus.SUCCEEDED
    assert job.get_result().attribute(OBJECTIVE) == 1.23


def test_job_failure_is_a_failed_job_not_an_exception(
    build_durable_runner: BuildDurableRunner,
) -> None:
    job = _settled(_network().solve(runner=_durable_runner(build_durable_runner, "infeasible")))

    assert job.get_status() is JobStatus.FAILED
    outcome = job.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


def test_dispatch_failure_records_a_failed_job(run_store: DurableRunStore, tmp_path: Path) -> None:
    # The executor cannot even accept the work; solve() records DISPATCH_ERROR and
    # returns rather than propagating, so this one is terminal without waiting.
    runner = Runner(
        run_store=run_store,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        executor=_RaisingExecutor(),
        handover=HandoverSpace(
            _unused_object_store(), SolvedNetworkWriter(DuckdbLimits.build_default(tmp_path))
        ),
    )

    job = _network().solve(runner=runner)

    assert job.get_status() is JobStatus.FAILED
    outcome = job.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_a_replayed_idempotency_key_solves_once(
    build_durable_runner: BuildDurableRunner,
) -> None:
    runner = _durable_runner(build_durable_runner)
    network = _network()

    first = _settled(network.solve(runner=runner, idempotency_key="retry-me"))
    second = network.solve(runner=runner, idempotency_key="retry-me")

    assert second.run_id == first.run_id
    assert len(runner.runs.list_jobs()) == 1


def _solved_ref(runner: Runner, job: SolveRun) -> NetworkRef:
    run_input = runner.runs.get(job.run_id).input
    assert isinstance(run_input, StoredVersionInput)
    return run_input.network


def test_an_edit_since_the_last_save_is_stored_before_it_is_solved(
    build_durable_runner: BuildDurableRunner,
) -> None:
    """The run names a stored version and the worker reads that version back, so an
    unstored edit would be solved as the network was before it."""
    runner = _durable_runner(build_durable_runner)
    network = _network()
    first = _solved_ref(runner, _settled(network.solve(runner=runner)))

    network.add_component("Bus", "b1")
    second = _solved_ref(runner, _settled(network.solve(runner=runner)))

    solved = get_warehouse().networks.get_version(
        network.model.network_key, version_id=second.version_id
    )
    assert [component.name for component in solved.network.components] == ["b1"]
    assert first.version_id != second.version_id


def test_an_edit_to_one_series_value_is_stored_before_it_is_solved(
    build_durable_runner: BuildDurableRunner,
) -> None:
    runner = _durable_runner(build_durable_runner)
    network = (
        _network()
        .set_timesteps(["t0", "t1"])
        .add_component("Bus", "b0")
        .add_component("Generator", "wind", bus="b0", p_max_pu=[0.5, 0.5])
    )
    first = _solved_ref(runner, _settled(network.solve(runner=runner)))

    network.get_component_handle("Generator", "wind").set(p_max_pu=[0.5, 0.25])
    second = _solved_ref(runner, _settled(network.solve(runner=runner)))

    assert first.version_id != second.version_id


def test_an_unedited_network_is_solved_at_the_version_it_already_has(
    build_durable_runner: BuildDurableRunner,
) -> None:
    """A second solve must not author a version: the idempotency key claims a run for
    one `NetworkRef`, so a new version every time would make a replay a new request."""
    runner = _durable_runner(build_durable_runner)
    network = _network()

    first = _settled(network.solve(runner=runner))
    second = _settled(network.solve(runner=runner))

    assert _solved_ref(runner, first) == _solved_ref(runner, second)


def test_a_changed_attachment_is_stored_before_it_is_solved(
    build_durable_runner: BuildDurableRunner,
) -> None:
    runner = _durable_runner(build_durable_runner)
    network = _network()
    network.model.attachments = {"stub/blob.bin": b"first"}
    first = _solved_ref(runner, _settled(network.solve(runner=runner)))

    network.model.attachments = {"stub/blob.bin": b"second"}
    second = _solved_ref(runner, _settled(network.solve(runner=runner)))

    solved = get_warehouse().networks.get_version(
        network.model.network_key, version_id=second.version_id
    )
    assert dict(solved.network.attachments) == {"stub/blob.bin": b"second"}
    assert first.version_id != second.version_id


def test_solve_does_not_change_what_the_network_holds(
    build_durable_runner: BuildDurableRunner,
) -> None:
    """Solving stores the network so its results have somewhere to go, so the copy the
    caller holds gains a project and a version. What it holds must not change: the
    results land on the version the run authors, never on the caller's model."""
    n = _network()
    before = n.model_dump()

    _settled(n.solve(runner=_durable_runner(build_durable_runner)))

    after = n.model_dump()
    assert after == before | {"project_name": after["project_name"]}


def test_solving_an_unfiled_network_files_it(build_durable_runner: BuildDurableRunner) -> None:
    n = _network()

    _settled(n.solve(runner=_durable_runner(build_durable_runner)))

    assert n.project_name == UNFILED_PROJECT
    assert n.version is not None


def test_solving_a_name_already_filed_appends_a_version_to_it(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # solve() reports every storage failure as a failed outcome, so a second run of the
    # same cell must not raise NetworkAlreadyExistsError out of the store-first step.
    runner = _durable_runner(build_durable_runner)
    first = _network()
    _settled(first.solve(runner=runner))

    again = _network()
    _settled(again.solve(runner=runner))

    assert again.project_name == UNFILED_PROJECT
    assert again.version not in (None, first.version)


def test_an_edit_since_the_last_save_is_stored_before_the_solve(
    build_durable_runner: BuildDurableRunner,
) -> None:
    # The run's NetworkRef is the parent of the version its results become, so it has to
    # name a version holding what was solved rather than the one before the edit.
    runner = _durable_runner(build_durable_runner)
    n = _network()
    _settled(n.solve(runner=runner))
    as_first_solved = n.version

    n.add_component("Bus", "b0")
    _settled(n.solve(runner=runner))

    assert n.version != as_first_solved
    read_back = get_warehouse().networks.get_version(
        NetworkKey(project=UNFILED_PROJECT, name=n.name), version_id=n.version
    )
    assert (
        read_back.network.find_component(ComponentKey(name="b0", component_type="Bus")) is not None
    )


def test_a_solve_that_changed_nothing_stores_nothing(
    build_durable_runner: BuildDurableRunner,
) -> None:
    runner = _durable_runner(build_durable_runner)
    n = _network()
    _settled(n.solve(runner=runner))
    as_first_solved = n.version

    _settled(n.solve(runner=runner))

    assert n.version == as_first_solved
