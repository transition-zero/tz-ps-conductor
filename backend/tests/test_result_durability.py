"""What a restarted process can still answer about a run that finished before it.

Every store and warehouse here is rebuilt from the same storage root, which is all a
restart is; nothing is carried over in memory.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import (
    RunFilter,
    RunRequest,
    RunStore,
    StorageConfig,
    build_solved_network_writer,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    JobStatus,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    Outcome,
    ParameterType,
    RecordResult,
    RunInput,
    RunMeasurements,
    RunTarget,
    SeriesIdentity,
    StoredVersionInput,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import SeriesSupport, ValueType
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor.dependencies import (
    build_object_store,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.project import Project

_FRAMEWORK = "faux"
_GAS = ComponentKey(name="gas", component_type="Generator")


class _Solved(NamedTuple):
    root: Path
    network: NetworkRef


def _naming(network: NetworkRef) -> RunFilter:
    return RunFilter(project=network.project, network=network.name, version_id=network.version_id)


class _FauxFramework(Framework):
    """Declares the one output the solver reports. Without a registered framework
    nothing can be called an output, so a version's results read as empty."""

    @property
    def name(self) -> str:
        return _FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name=_GAS.component_type,
                framework_name=_FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    ParameterType(
                        name="p",
                        framework_name=_FRAMEWORK,
                        value_type=ValueType.FLOAT,
                        series_support=SeriesSupport.OPTIONAL,
                        display_name="p",
                        is_output_field=True,
                        kind=AttributeKind.RESULT,
                    ),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def faux_framework() -> Framework:
    return Framework.register(_FauxFramework())


class _Solver:
    framework = _FRAMEWORK

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return write_solved_handover(
            request.output_handover,
            metadata={OBJECTIVE: 1500.0},
            timesteps=("now", "later"),
            series={SeriesIdentity(_GAS.component_type, _GAS.name, "p"): (30.0, 20.0)},
        )


class _InlineExecutor:
    """Solves on the caller's thread, so the run is finished by the time solve returns."""

    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        # After construction, because a Runner builds its worker and needs the executor to.
        self._worker = worker

    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None, "no worker bound"
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        self._worker.record_outcome(job_id, self._worker.publish(job_id, attempt))


def _runner(root: Path) -> Runner:
    """A fresh runner over the storage root, which is what a restarted process builds."""
    return _runner_storing_in(SqliteRunStore(StorageConfig(root_path=str(root)).jobs_url), root)


def _runner_storing_in(run_store: RunStore, root: Path) -> Runner:
    store = _object_store(root)
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(_Solver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(
            store, build_solved_network_writer(StorageConfig(root_path=str(root)))
        ),
    )
    executor.bind(runner.worker)
    return runner


def _object_store(root: Path) -> ObjectStore:
    """Rooted on disk, because each restart here opens the same storage root again."""
    return build_object_store(StorageConfig(root_path=str(root)))


class _RefusingTheFirstCompletion(SqliteRunStore):
    """Stands in for the database being unreachable at the moment the outcome is
    written, which is the one window between the results and the record."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self._has_refused = False

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        if not self._has_refused:
            self._has_refused = True
            raise OSError("the database was unreachable")
        return super().record_outcome(
            job_id, outcome, output_version_id=output_version_id, measurements=measurements
        )


def _authored_by(run_id: str) -> VersionId | None:
    history = get_warehouse().networks.list_versions(NetworkKey(project="acme", name="baseline"))
    return next((info.version_id for info in history if info.authoring_run_id == run_id), None)


def _baseline_model() -> NetworkModel:
    """The solver reports a p for this generator, and a result only lands on a component
    the network being solved actually holds."""
    model = NetworkModel(project_name="acme", name="baseline", framework_name=_FRAMEWORK)
    model.add_or_replace(ComponentModel(name=_GAS.name, component_type=_GAS.component_type))
    return model


def _store_the_baseline() -> NetworkRef:
    warehouse = get_warehouse()
    Project.build_factory(warehouse, get_series_staging_space()).create("acme")
    version = warehouse.networks.add(_baseline_model(), "create network")
    return NetworkRef(project="acme", name="baseline", version_id=version.version_id)


@pytest.fixture
def solved(tmp_path: Path) -> _Solved:
    baseline = _store_the_baseline()
    run_id = _runner(tmp_path).solve(
        RunRequest(
            method="optimize", input=StoredVersionInput(network=baseline), target=NewVersionTarget()
        )
    )
    assert _runner(tmp_path).get_status(run_id) is JobStatus.SUCCEEDED
    return _Solved(tmp_path, baseline)


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_objective(
    solved: _Solved,
) -> None:
    restarted = _runner(solved.root)
    run_id = restarted.list_runs()[0].run.run_id

    assert restarted.get_result(run_id).attribute(OBJECTIVE) == 1500.0


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_parameters(
    solved: _Solved,
) -> None:
    restarted = _runner(solved.root)
    run_id = restarted.list_runs()[0].run.run_id

    assert restarted.get_result(run_id).result_parameters[_GAS][0].values.tolist() == [30.0, 20.0]


def test_the_network_a_run_solved_survives_a_restart(solved: _Solved) -> None:
    run = _runner(solved.root).list_runs(_naming(solved.network))[0].run

    assert run.input == StoredVersionInput(network=solved.network)


def test_a_run_is_finished_only_once_its_results_are_readable(solved: _Solved) -> None:
    restarted = _runner(solved.root)
    run = restarted.list_runs()[0].run

    assert run.finished_at is not None
    assert restarted.get_run(run.run_id).output_version_id is not None


def test_a_completion_that_never_recorded_is_repaired_by_a_redelivery(tmp_path: Path) -> None:
    """The results are published before the outcome, so a redelivery has only the
    record left to write, and it must write it rather than read as a duplicate."""
    store = _RefusingTheFirstCompletion(StorageConfig(root_path=str(tmp_path)).jobs_url)
    runner = _runner_storing_in(store, tmp_path)
    run_id = runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=_store_the_baseline()),
            target=NewVersionTarget(),
        )
    )
    assert runner.get_status(run_id) is JobStatus.RUNNING

    runner.record_outcome(runner.get_latest_job(run_id).job_id, Outcome.build_success())

    restarted = _runner(tmp_path)
    assert restarted.get_status(run_id) is JobStatus.SUCCEEDED
    assert restarted.get_run(run_id).finished_at is not None
    # The version was written before the record was attempted, so it survives the
    # failure. The run's pointer to it does not: a redelivery through the inbound seam
    # carries an outcome and no version.
    assert restarted.get_run(run_id).output_version_id is None
    assert _authored_by(run_id) is not None


def test_a_repaired_run_still_serves_its_results(tmp_path: Path) -> None:
    """The redelivery left the run naming no version, so the read has to find the one
    whose author is this run. Reporting the run as unfinished instead would leave
    results that exist unreachable for good."""
    store = _RefusingTheFirstCompletion(StorageConfig(root_path=str(tmp_path)).jobs_url)
    runner = _runner_storing_in(store, tmp_path)
    run_id = runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=_store_the_baseline()),
            target=NewVersionTarget(),
        )
    )
    runner.record_outcome(runner.get_latest_job(run_id).job_id, Outcome.build_success())

    read = _runner(tmp_path).get_result(run_id)

    assert read.attribute(OBJECTIVE) == 1500.0
    assert read.result_parameters[_GAS][0].values.tolist() == [30.0, 20.0]


def test_a_further_attempt_does_not_hide_the_results_the_run_holds(solved: _Solved) -> None:
    """Results key to the run, so a run that finished still answers with them once a
    later attempt is its most recent."""
    restarted = _runner(solved.root)
    run_id = restarted.list_runs()[0].run.run_id
    restarted.runs.create_job(run_id)

    assert restarted.get_result(run_id).result_parameters[_GAS][0].values.tolist() == [30.0, 20.0]


def test_one_entry_per_solve_however_many_attempts_it_took(solved: _Solved) -> None:
    """A retry is a second job against the same run, not a second run."""
    restarted = _runner(solved.root)
    run_id = restarted.list_runs()[0].run.run_id
    restarted.runs.create_job(run_id)

    assert [entry.run.run_id for entry in restarted.list_runs(_naming(solved.network))] == [run_id]
    assert len(restarted.runs.list_jobs(run_id)) == 2
