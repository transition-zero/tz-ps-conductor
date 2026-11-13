"""A run that reads a handover and writes a handover, and writes no warehouse version."""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import NamedTuple

import duckdb
import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_datawarehouse import (
    DuckdbLimits,
    NetworkWarehouse,
    ProjectWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_expressions import AttributeKind
from tz_ps_models import (
    OBJECTIVE,
    RESULTS_RUN_ID,
    SOLVE_TIME,
    ComponentModel,
    ComponentType,
    Framework,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    MethodWrites,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunInput,
    RunMethod,
    RunTarget,
    SeriesIdentity,
    SeriesSupport,
    StoredVersionInput,
    ValueType,
    VersionId,
)
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import (
    FailureReason,
    HandoverKeyReservedError,
    HandoverKeySharedError,
    HandoverSpace,
    JobStatus,
    LocalSolveWorker,
    ResultNotStoredError,
    Runner,
    RunTargetMismatchError,
    SolveError,
    SolverRegistry,
)
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "faux"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEPS = ("t0", "t1")

_GAS_P = SeriesIdentity("Generator", "gas", "p")

_GAS_P_MAX_PU = SeriesIdentity("Generator", "gas", "p_max_pu")


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


INPUT_KEYS = _build_keys("workflow-run/run-7/load")

TARGET_KEYS = _build_keys("workflow-run/run-7/solve")

HANDOVER_REQUEST = RunRequest(
    method="optimize",
    input=HandoverInput(framework=FRAMEWORK, keys=INPUT_KEYS),
    target=HandoverTarget(keys=TARGET_KEYS),
)


class _DispatchingSolver:
    """Dispatches gas at 30 and 40 on its first solve, and 10 more on each solve after."""

    framework = FRAMEWORK

    def __init__(self, failure: FailureReason | None = None) -> None:
        self.requests: list[SolveRequest] = []
        self._failure = failure

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.requests.append(request)
        if self._failure is not None:
            raise SolveError(self._failure, detail="no feasible dispatch")
        extra = 10.0 * (len(self.requests) - 1)
        return write_solved_handover(
            request.output_handover,
            metadata={OBJECTIVE: 1500.0, SOLVE_TIME: 2.5},
            timesteps=TIMESTEPS,
            series={_GAS_P: (30.0 + extra, 40.0 + extra)},
        )


class _InlineExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        self._worker.record_outcome(job_id, self._worker.publish(job_id, attempt))


class _Solving(NamedTuple):
    runner: Runner
    solver: _DispatchingSolver
    version_before: VersionId


def _build_runner(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    solver: _DispatchingSolver,
) -> Runner:
    solvers = SolverRegistry(SolverDependencies(object_store=space.object_store))
    solvers.add_solver(solver)
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        solvers=solvers,
        executor=executor,
        handover=space,
    )
    executor.bind(runner.worker)
    return runner


def _input_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=FRAMEWORK, timesteps=TIMESTEPS
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=frozenset({"p_max_pu"})
    )
    return network


@pytest.fixture
def space(handover_store: ObjectStore, tmp_path: Path) -> HandoverSpace:
    return HandoverSpace(handover_store, SolvedNetworkWriter(DuckdbLimits.build_default(tmp_path)))


@pytest.fixture
def stored_version(networks: NetworkWarehouse, projects: ProjectWarehouse) -> VersionId:
    projects.create(ProjectModel(name=KEY.project))
    return networks.add(_input_network(), "create network").version_id


@pytest.fixture
def input_handover(
    networks: NetworkWarehouse, space: HandoverSpace, stored_version: VersionId
) -> NetworkHandover:
    handover = space.build_handover_from_record(INPUT_KEYS)
    networks.write_handover(KEY, handover, stored_version)
    return handover


def _solving(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    solver: _DispatchingSolver,
) -> _Solving:
    runner = _build_runner(run_store, networks, projects, space, solver)
    return _Solving(runner, solver, networks.get_record(KEY).version.version_id)


@pytest.fixture
def solving(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    input_handover: NetworkHandover,
) -> _Solving:
    return _solving(run_store, networks, projects, space, _DispatchingSolver())


@pytest.fixture
def failing(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    input_handover: NetworkHandover,
) -> _Solving:
    return _solving(
        run_store, networks, projects, space, _DispatchingSolver(FailureReason.INFEASIBLE)
    )


def _read_rows(handover: NetworkHandover) -> dict[SeriesIdentity, list[float]]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            "SELECT component_type, component_name, attribute, value "
            f"FROM read_parquet('{SERIES_URL}') ORDER BY attribute, timestep_index"
        ).fetchall()
    held: dict[SeriesIdentity, list[float]] = {}
    for component_type, component_name, attribute, value in found:
        held.setdefault(SeriesIdentity(component_type, component_name, attribute), []).append(value)
    return held


def _read_topology(handover: NetworkHandover) -> dict[str, object]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, object] = json.loads(stream.read().decode("utf-8"))
    return loaded


class TestASolveFromAHandoverIntoAHandover:
    def test_the_solver_is_asked_for_the_run_s_method(self, solving: _Solving) -> None:
        # Act
        solving.runner.solve(HANDOVER_REQUEST.model_copy(update={"method": "fix"}))

        # Assert
        assert [request.method for request in solving.solver.requests] == ["fix"]

    def test_the_target_holds_the_input_network_and_the_solved_series(
        self, solving: _Solving, space: HandoverSpace
    ) -> None:
        solving.runner.solve(HANDOVER_REQUEST)

        target = space.build_handover_from_record(TARGET_KEYS)
        assert _read_rows(target) == {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.1, 0.2]}

    def test_the_target_reports_that_the_solve_succeeded(
        self, solving: _Solving, space: HandoverSpace
    ) -> None:
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        topology = _read_topology(space.build_handover_from_record(TARGET_KEYS))
        assert (topology["status"], topology["metadata"]) == (
            "succeeded",
            {OBJECTIVE: 1500.0, SOLVE_TIME: 2.5, RESULTS_RUN_ID: run_id},
        )

    def test_the_solver_reads_the_input_in_place(self, solving: _Solving) -> None:
        solving.runner.solve(HANDOVER_REQUEST)

        assert [request.input_handover.as_record() for request in solving.solver.requests] == [
            INPUT_KEYS
        ]

    def test_the_run_succeeds_and_writes_no_version(
        self, solving: _Solving, networks: NetworkWarehouse
    ) -> None:
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        assert solving.runner.get_status(run_id) is JobStatus.SUCCEEDED
        assert solving.runner.get_run(run_id).output_version_id is None
        assert networks.get_record(KEY).version.version_id == solving.version_before

    def test_the_run_measures_the_solve_from_the_target(self, solving: _Solving) -> None:
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        run = solving.runner.get_run(run_id)
        assert (run.objective, run.solve_seconds) == (1500.0, 2.5)

    def test_recording_the_outcome_keeps_the_target_and_the_input(
        self, solving: _Solving, handover_store: ObjectStore
    ) -> None:
        solving.runner.solve(HANDOVER_REQUEST)

        kept = [
            *INPUT_KEYS.model_dump(exclude_none=True).values(),
            *TARGET_KEYS.model_dump(exclude_none=True).values(),
        ]
        assert all(handover_store.exists(key) for key in kept)

    def test_recording_the_outcome_still_deletes_the_scratch_output(
        self, solving: _Solving, handover_store: ObjectStore
    ) -> None:
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        job_id = solving.runner.get_latest_job(run_id).job_id
        assert list(handover_store.iterate_keys_under(ObjectKey(f"handover/{job_id}"))) == []

    def test_the_run_s_result_is_not_stored(self, solving: _Solving) -> None:
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        with pytest.raises(ResultNotStoredError):
            solving.runner.get_result(run_id)

    def test_the_target_is_the_input_of_a_later_solve(
        self, solving: _Solving, space: HandoverSpace
    ) -> None:
        solving.runner.solve(HANDOVER_REQUEST)
        later_keys = _build_keys("workflow-run/run-7/solve-again")

        solving.runner.solve(
            RunRequest(
                method="optimize",
                input=HandoverInput(framework=FRAMEWORK, keys=TARGET_KEYS),
                target=HandoverTarget(keys=later_keys),
            )
        )

        later = space.build_handover_from_record(later_keys)
        assert _read_rows(later) == {_GAS_P: [40.0, 50.0], _GAS_P_MAX_PU: [0.1, 0.2]}


class TestAFailedSolveFromAHandover:
    def test_the_target_holds_the_input_network_alone(
        self, failing: _Solving, space: HandoverSpace
    ) -> None:
        failing.runner.solve(HANDOVER_REQUEST)

        assert _read_rows(space.build_handover_from_record(TARGET_KEYS)) == {
            _GAS_P_MAX_PU: [0.1, 0.2]
        }

    def test_the_target_reports_the_failure(self, failing: _Solving, space: HandoverSpace) -> None:
        failing.runner.solve(HANDOVER_REQUEST)

        assert _read_topology(space.build_handover_from_record(TARGET_KEYS))["status"] == (
            "infeasible"
        )

    def test_the_run_fails_for_the_solver_s_reason(self, failing: _Solving) -> None:
        run_id = failing.runner.solve(HANDOVER_REQUEST)

        outcome = failing.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.INFEASIBLE


def _fail_the_write(*_: object) -> None:
    raise OSError("disk full")


class TestAFailedSolveWhoseTargetIsNotWritten:
    @pytest.fixture(autouse=True)
    def _failed_write(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(HandoverSpace, "write_network_without_results", _fail_the_write)

    def test_the_run_fails_for_the_solver_s_reason(self, failing: _Solving) -> None:
        run_id = failing.runner.solve(HANDOVER_REQUEST)

        outcome = failing.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.INFEASIBLE

    def test_the_detail_says_the_target_was_not_written(self, failing: _Solving) -> None:
        run_id = failing.runner.solve(HANDOVER_REQUEST)

        outcome = failing.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.detail == (
            "no feasible dispatch; the target was not written: OSError: disk full"
        )


@pytest.fixture
def missing_input(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    stored_version: VersionId,
) -> _Solving:
    return _solving(run_store, networks, projects, space, _DispatchingSolver())


class TestASolveFromAHandoverThatIsNotStored:
    def test_the_run_fails_naming_the_missing_input(self, missing_input: _Solving) -> None:
        run_id = missing_input.runner.solve(HANDOVER_REQUEST)

        outcome = missing_input.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.UNKNOWN
        assert outcome.detail is not None
        assert outcome.detail.startswith(
            "the input handover 'workflow-run/run-7/load/topology.json' is not stored"
        )

    def test_the_solver_is_not_called(self, missing_input: _Solving) -> None:
        missing_input.runner.solve(HANDOVER_REQUEST)

        assert missing_input.solver.requests == []


def _with_key(keys: HandoverKeys, field: str, key: str) -> HandoverKeys:
    return keys.model_copy(update={field: ObjectKey(key)})


_RESERVED = "handover/job-1/1/input/topology.json"


@pytest.mark.parametrize(
    "request_with_a_reserved_key",
    [
        HANDOVER_REQUEST.model_copy(
            update={
                "input": HandoverInput(
                    framework=FRAMEWORK, keys=_with_key(INPUT_KEYS, "topology", _RESERVED)
                )
            }
        ),
        HANDOVER_REQUEST.model_copy(
            update={
                "input": HandoverInput(
                    framework=FRAMEWORK, keys=_with_key(INPUT_KEYS, "series", _RESERVED)
                )
            }
        ),
        HANDOVER_REQUEST.model_copy(
            update={"target": HandoverTarget(keys=_with_key(TARGET_KEYS, "topology", _RESERVED))}
        ),
        HANDOVER_REQUEST.model_copy(
            update={"target": HandoverTarget(keys=_with_key(TARGET_KEYS, "series", _RESERVED))}
        ),
        HANDOVER_REQUEST.model_copy(
            update={"target": HandoverTarget(keys=_with_key(TARGET_KEYS, "series", "Handover/x"))}
        ),
    ],
    ids=["input topology", "input series", "target topology", "target series", "another case"],
)
class TestAKeyUnderTheRunnersHandoversIsRefused:
    def test_the_solve_is_refused(
        self, solving: _Solving, request_with_a_reserved_key: RunRequest
    ) -> None:
        with pytest.raises(HandoverKeyReservedError):
            solving.runner.solve(request_with_a_reserved_key)

    def test_no_run_is_recorded(
        self, solving: _Solving, request_with_a_reserved_key: RunRequest
    ) -> None:
        with pytest.raises(HandoverKeyReservedError):
            solving.runner.solve(request_with_a_reserved_key)

        assert solving.runner.read_run_count() == 0


@pytest.mark.parametrize(
    "target_keys",
    [
        INPUT_KEYS,
        _with_key(TARGET_KEYS, "topology", INPUT_KEYS.series),
        _with_key(TARGET_KEYS, "series", INPUT_KEYS.topology),
        _with_key(TARGET_KEYS, "series", TARGET_KEYS.topology),
        _with_key(TARGET_KEYS, "series", INPUT_KEYS.series.upper()),
        _with_key(_with_key(TARGET_KEYS, "topology", "caf\u00e9/a"), "series", "cafe\u0301/a"),
    ],
    ids=[
        "the input's keys",
        "input series as target topology",
        "input topology as target series",
        "one key for both target objects",
        "another case",
        "another normalisation",
    ],
)
class TestAKeyTheRunAlreadyNamesIsRefused:
    def test_the_solve_is_refused(self, solving: _Solving, target_keys: HandoverKeys) -> None:
        with pytest.raises(HandoverKeySharedError):
            solving.runner.solve(
                HANDOVER_REQUEST.model_copy(update={"target": HandoverTarget(keys=target_keys)})
            )

    def test_no_run_is_recorded(self, solving: _Solving, target_keys: HandoverKeys) -> None:
        with pytest.raises(HandoverKeySharedError):
            solving.runner.solve(
                HANDOVER_REQUEST.model_copy(update={"target": HandoverTarget(keys=target_keys)})
            )

        assert solving.runner.read_run_count() == 0


def test_a_key_that_only_begins_with_the_word_is_accepted(solving: _Solving) -> None:
    keys = _build_keys("handovers/run-7/solve")

    run_id = solving.runner.solve(
        HANDOVER_REQUEST.model_copy(update={"target": HandoverTarget(keys=keys)})
    )

    assert solving.runner.get_status(run_id) is JobStatus.SUCCEEDED


_STORED = NetworkRef(project=KEY.project, name=KEY.name, version_id=VersionId("v1"))


@pytest.mark.parametrize(
    "mismatched",
    [
        RunRequest(
            method="optimize",
            input=HandoverInput(framework=FRAMEWORK, keys=INPUT_KEYS),
            target=NewVersionTarget(),
        ),
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=_STORED),
            target=HandoverTarget(keys=TARGET_KEYS),
        ),
    ],
    ids=["handover into a new version", "stored version into a handover"],
)
class TestATargetThatDoesNotMatchItsInputIsRefused:
    def test_the_solve_is_refused(self, solving: _Solving, mismatched: RunRequest) -> None:
        with pytest.raises(RunTargetMismatchError):
            solving.runner.solve(mismatched)

    def test_no_run_is_recorded(self, solving: _Solving, mismatched: RunRequest) -> None:
        with pytest.raises(RunTargetMismatchError):
            solving.runner.solve(mismatched)

        assert solving.runner.read_run_count() == 0


def _faux_parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _FauxFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _faux_parameter_type("p", is_output=True),
                    _faux_parameter_type("p_max_pu", is_output=False),
                ),
            ),
        )

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return (
            RunMethod(name="optimize", label="Optimize", description="Solves it."),
            RunMethod(name="fix", label="Fix", description="Fixes it.", writes=MethodWrites.INPUTS),
        )

    def build_component(self, data: dict[str, object]) -> ComponentModel:
        return ComponentModel.model_validate(data)

    def import_network(self, network: object, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("a stub framework imports nothing")


class _FixingSolver(_DispatchingSolver):
    """Writes a changed input beside an output series the target must not take."""

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.requests.append(request)
        return write_solved_handover(
            request.output_handover,
            timesteps=TIMESTEPS,
            series={_GAS_P: (30.0, 40.0), _GAS_P_MAX_PU: (0.5, 0.6)},
        )


@pytest.fixture
def fixing(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    input_handover: NetworkHandover,
    monkeypatch: pytest.MonkeyPatch,
) -> _Solving:
    framework = _FauxFramework()
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    return _solving(run_store, networks, projects, space, _FixingSolver())


class TestAFixFromAHandoverIntoAHandover:
    def test_the_target_holds_the_changed_inputs_and_no_results(
        self, fixing: _Solving, space: HandoverSpace
    ) -> None:
        # Act
        fixing.runner.solve(HANDOVER_REQUEST.model_copy(update={"method": "fix"}))

        # Assert
        target = space.build_handover_from_record(TARGET_KEYS)
        assert _read_rows(target) == {_GAS_P_MAX_PU: [0.5, 0.6]}
        assert (_read_topology(target)["status"], _read_topology(target)["metadata"]) == (
            "not_run",
            {},
        )
