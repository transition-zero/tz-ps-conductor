from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_models import OBJECTIVE as RUN_OBJECTIVE
from tz_ps_models import FailureReason, RunInput, RunTarget, SeriesIdentity
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolveError,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.api_client import (
    DISPATCH_PER_SNAPSHOT,
    FRAMEWORK,
    OBJECTIVE,
    SNAPSHOT,
    SNAPSHOTS,
)
from tz_ps_conductor.dependencies import build_object_store, get_config, get_warehouse

SolvedResult = Callable[[NetworkHandover], NetworkHandover]
"""Writes the output handover a test's solver reports."""

Dispatch = Mapping[SeriesIdentity, tuple[float, ...]]
"""One solved series each, keyed by component type, component name and attribute."""


class _StubSolver:
    framework = FRAMEWORK

    def __init__(self, solved: SolvedResult, *, is_provisioned: bool = True) -> None:
        self._solved = solved
        self._is_provisioned = is_provisioned

    def is_provisioned(self) -> bool:
        return self._is_provisioned

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return self._solved(request.output_handover)


class _InlineExecutor:
    """Solves on the caller's thread. The app's lifespan owns the process's one DBOS
    runtime and registers the real solvers with it, so a stub solver is only reachable
    off the durable path."""

    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        # After construction, because a Runner builds its worker and needs the executor to.
        self._worker = worker

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None, "no worker bound"
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        self._worker.record_outcome(job_id, self._worker.publish(job_id, attempt))


def build_stub_runner(
    run_store: DurableRunStore, solved: SolvedResult, *, is_provisioned: bool = True
) -> Runner:
    store = build_configured_object_store()
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(_StubSolver(solved, is_provisioned=is_provisioned))
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        # The same warehouse the app reads, so the version the solve authors is one a
        # test can then fetch back over HTTP.
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(store, build_solved_network_writer(get_config(StorageConfig))),
    )
    executor.bind(runner.worker)
    return runner


def build_configured_object_store() -> ObjectStore:
    return build_object_store(get_config(StorageConfig))


def build_reported_result(
    series: Dispatch, timesteps: tuple[str, ...] = (SNAPSHOT,)
) -> SolvedResult:
    def write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover, metadata={RUN_OBJECTIVE: OBJECTIVE}, timesteps=timesteps, series=series
        )

    return write


def build_generator_output(name: str, attribute: str = "p") -> SeriesIdentity:
    return SeriesIdentity("Generator", name, attribute)


def build_output_result(name: str, value: str) -> SolvedResult:
    return build_reported_result({build_generator_output(name): (float(value),)})


def build_series_result(
    name: str, values: tuple[float, ...] = DISPATCH_PER_SNAPSHOT
) -> SolvedResult:
    return build_reported_result({build_generator_output(name): values}, SNAPSHOTS)


def build_input_reported_result(name: str) -> SolvedResult:
    """A solver reads its results off frames that carry the inputs as well, so one can
    report p_max_pu beside the p it solved for."""
    return build_reported_result(
        {build_generator_output(name): (30.0,), build_generator_output(name, "p_max_pu"): (0.9,)}
    )


def build_undeclared_type_result(type_name: str) -> SolvedResult:
    return build_reported_result(
        {build_generator_output("gas"): (30.0,), SeriesIdentity(type_name, "thing", "p"): (1.0,)}
    )


def build_refusing_result(reason: FailureReason) -> SolvedResult:
    def refuse(handover: NetworkHandover) -> NetworkHandover:
        raise SolveError(reason, detail="no feasible dispatch")

    return refuse
