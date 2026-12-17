"""A run that reads a handover and writes a handover, and writes no warehouse version."""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import NamedTuple, cast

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
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    OBJECTIVE,
    RESULTS_RUN_ID,
    SOLVE_TIME,
    ComponentModel,
    ComponentType,
    DimensionLabel,
    Framework,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    MethodWrites,
    NetworkDimension,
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
    RunWarning,
    SeriesIdentity,
    SeriesSupport,
    SolveOption,
    SolveOptions,
    SolveOptionType,
    StoredVersionInput,
    ValueKind,
    ValueType,
    VersionId,
    build_fix_applied_key,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.values import MetadataValue
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolverDependencies,
    SolveRequest,
    SolveTask,
    WritableBinaryStream,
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
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values
from tz_ps_testing.handover_runs_before_run_values import (
    HandoverRunBeforeRunValues,
    write_handover_run_before_run_values,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "faux"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEPS = ("t0", "t1")

_GAS_P = SeriesIdentity("Generator", "gas", "p")

_GAS_P_MAX_PU = SeriesIdentity("Generator", "gas", "p_max_pu")


INPUT_KEYS = build_handover_keys("workflow-run/run-7/load")

TARGET_KEYS = build_handover_keys("workflow-run/run-7/solve")

HANDOVER_REQUEST = RunRequest(
    method="optimize",
    input=HandoverInput(framework=FRAMEWORK, keys=INPUT_KEYS),
    target=HandoverTarget(keys=TARGET_KEYS),
)

MEASURED_TARGET_KEYS = build_handover_keys_with_run_values("workflow-run/run-7/solve")

MEASURED_REQUEST = HANDOVER_REQUEST.model_copy(
    update={"target": HandoverTarget(keys=MEASURED_TARGET_KEYS)}
)

# The worker copies the object and does not read it, so any bytes stand for the parquet.
_RUN_VALUES = b"the run values of the solve"

_RUN_BEFORE = "run-before"

_JOB_BEFORE = "job-before"

_RUN_RECORDED_BEFORE = HandoverRunBeforeRunValues(
    run_id=_RUN_BEFORE,
    job_id=_JOB_BEFORE,
    framework=FRAMEWORK,
    input_keys=INPUT_KEYS,
    target_keys=TARGET_KEYS,
    created_at="2020-01-01T00:00:00+00:00",
)


class _DispatchingSolver:
    """Dispatches gas at 30 and 40 on its first solve, and 10 more on each solve after, and
    writes run values as a solver does."""

    framework = FRAMEWORK

    def __init__(
        self, failure: FailureReason | None = None, run_values: bytes | None = _RUN_VALUES
    ) -> None:
        self.requests: list[SolveRequest] = []
        self._failure = failure
        self._run_values = run_values

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.requests.append(request)
        if self._failure is not None:
            raise SolveError(self._failure, detail="no feasible dispatch")
        extra = 10.0 * (len(self.requests) - 1)
        run_values = request.output_handover.run_values
        if run_values is not None and self._run_values is not None:
            with run_values.open_for_write() as stream:
                stream.write(self._run_values)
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
        later_keys = build_handover_keys("workflow-run/run-7/solve-again")

        solving.runner.solve(
            RunRequest(
                method="optimize",
                input=HandoverInput(framework=FRAMEWORK, keys=TARGET_KEYS),
                target=HandoverTarget(keys=later_keys),
            )
        )

        later = space.build_handover_from_record(later_keys)
        assert _read_rows(later) == {_GAS_P: [40.0, 50.0], _GAS_P_MAX_PU: [0.1, 0.2]}


class TestTheRunValuesKeyOfASolveFromAHandover:
    """The solver is handed the key under which it writes its run values. A network that
    holds a dimension has one of its own, which an app released before it does not read."""

    def test_a_network_with_no_dimension_is_handed_the_key_it_had(self, solving: _Solving) -> None:
        solving.runner.solve(HANDOVER_REQUEST)

        (request,) = solving.solver.requests
        handed = request.output_handover.as_record()
        assert handed.run_values is not None
        assert handed.run_values_by_label is None

    @pytest.fixture
    def solving_with_a_dimension(
        self,
        run_store: RunStore,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        space: HandoverSpace,
    ) -> _Solving:
        network = _input_network()
        network.set_dimensions(
            [
                NetworkDimension(
                    name="scenario",
                    labels=(
                        DimensionLabel(key="low", name="Low"),
                        DimensionLabel(key="high", name="High"),
                    ),
                )
            ]
        )
        projects.create(ProjectModel(name=KEY.project))
        version = networks.add(network, "create network").version_id
        networks.write_handover(KEY, space.build_handover_from_record(INPUT_KEYS), version)
        return _solving(run_store, networks, projects, space, _DispatchingSolver())

    def test_a_network_that_holds_a_dimension_is_handed_a_key_of_its_own(
        self, solving_with_a_dimension: _Solving
    ) -> None:
        solving_with_a_dimension.runner.solve(HANDOVER_REQUEST)

        (request,) = solving_with_a_dimension.solver.requests
        handed = request.output_handover.as_record()
        assert handed.run_values is None
        assert handed.run_values_by_label is not None

    def test_a_target_that_names_the_key_it_had_holds_no_run_values_of_a_network_with_a_dimension(
        self, solving_with_a_dimension: _Solving, space: HandoverSpace, handover_store: ObjectStore
    ) -> None:
        """The rows of each label would otherwise sit under the key an app released before
        dimensions reads, and that app adds every row."""
        # Arrange
        key = _write_earlier_run_values(handover_store)

        # Act
        run_id = solving_with_a_dimension.runner.solve(MEASURED_REQUEST)

        # Assert
        assert solving_with_a_dimension.runner.get_status(run_id) is JobStatus.SUCCEEDED
        (request,) = solving_with_a_dimension.solver.requests
        assert request.output_handover.as_record().run_values_by_label is not None
        target = space.build_handover_from_record(MEASURED_TARGET_KEYS)
        assert _read_topology(target)["status"] == "succeeded"
        assert _read_rows(target)
        assert not handover_store.exists(key)
        written = handover_store.iterate_keys_under(ObjectKey("workflow-run/run-7/solve"))
        assert [held for held in written if "run_values" in held] == []

    def test_an_input_whose_document_cannot_be_read_fails_the_run_as_a_storage_error(
        self, solving: _Solving, handover_store: ObjectStore
    ) -> None:
        # Arrange
        with handover_store.open_for_write(INPUT_KEYS.topology) as stream:
            stream.write(b"not a document")

        # Act
        run_id = solving.runner.solve(HANDOVER_REQUEST)

        # Assert
        outcome = solving.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.STORAGE_ERROR
        assert solving.solver.requests == []


def _read_object(store: ObjectStore, key: ObjectKey | None) -> bytes:
    assert key is not None
    with store.open_for_read_seekable(key) as stream:
        return stream.read()


def _write_earlier_run_values(store: ObjectStore) -> ObjectKey:
    key = MEASURED_TARGET_KEYS.run_values
    assert key is not None
    with store.open_for_write(key) as stream:
        stream.write(b"the run values of an earlier write")
    return key


class TestASolveIntoATargetThatNamesRunValues:
    def test_the_target_holds_the_run_values_that_the_solve_wrote(
        self, solving: _Solving, handover_store: ObjectStore
    ) -> None:
        solving.runner.solve(MEASURED_REQUEST)

        assert _read_object(handover_store, MEASURED_TARGET_KEYS.run_values) == _RUN_VALUES

    def test_a_solve_that_wrote_no_run_values_leaves_the_target_with_none(
        self,
        run_store: RunStore,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        space: HandoverSpace,
        input_handover: NetworkHandover,
        handover_store: ObjectStore,
    ) -> None:
        # Arrange
        key = _write_earlier_run_values(handover_store)
        solver = _DispatchingSolver(run_values=None)
        runner = _solving(run_store, networks, projects, space, solver).runner

        # Act
        run_id = runner.solve(MEASURED_REQUEST)

        # Assert
        assert runner.get_status(run_id) is JobStatus.SUCCEEDED
        assert not handover_store.exists(key)


class _RunValuesRefusingStore(InMemoryObjectStore):
    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        if key == MEASURED_TARGET_KEYS.run_values:
            raise OSError("disk full")
        with super().open_for_write(key) as stream:
            yield stream


class TestATargetWhoseRunValuesAreNotWritten:
    @pytest.fixture
    def handover_store(self) -> ObjectStore:
        return _RunValuesRefusingStore()

    def test_the_target_is_discarded(self, solving: _Solving, handover_store: ObjectStore) -> None:
        solving.runner.solve(MEASURED_REQUEST)

        assert not handover_store.exists(MEASURED_TARGET_KEYS.topology)

    def test_the_run_fails_as_a_storage_error(self, solving: _Solving) -> None:
        run_id = solving.runner.solve(MEASURED_REQUEST)

        outcome = solving.runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.STORAGE_ERROR


class TestARunRecordedBeforeATargetNamedRunValues:
    def test_its_job_succeeds_after_an_upgrade_and_its_target_holds_the_solved_network(
        self,
        database_url: str,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        space: HandoverSpace,
        input_handover: NetworkHandover,
    ) -> None:
        # Arrange
        write_handover_run_before_run_values(database_url, _RUN_RECORDED_BEFORE)
        store = SqliteRunStore(database_url)
        worker = _build_runner(store, networks, projects, space, _DispatchingSolver()).worker
        task = SolveTask(_JOB_BEFORE, HANDOVER_REQUEST.input, HANDOVER_REQUEST.target, {}, 1)

        # Act
        worker.record_outcome(_JOB_BEFORE, worker.publish(_JOB_BEFORE, worker.solve(task)))

        # Assert
        assert store.get_job(_JOB_BEFORE).status is JobStatus.SUCCEEDED
        target = space.build_handover_from_record(TARGET_KEYS)
        assert _read_rows(target) == {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.1, 0.2]}


class TestAFailedSolveFromAHandover:
    def test_the_target_keeps_no_run_values_of_an_earlier_write(
        self, failing: _Solving, handover_store: ObjectStore
    ) -> None:
        key = _write_earlier_run_values(handover_store)

        failing.runner.solve(MEASURED_REQUEST)

        assert not handover_store.exists(key)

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
        HANDOVER_REQUEST.model_copy(
            update={"target": HandoverTarget(keys=_with_key(TARGET_KEYS, "run_values", _RESERVED))}
        ),
    ],
    ids=[
        "input topology",
        "input series",
        "target topology",
        "target series",
        "another case",
        "target run values",
    ],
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
        _with_key(TARGET_KEYS, "run_values", INPUT_KEYS.topology),
        _with_key(TARGET_KEYS, "run_values", TARGET_KEYS.series),
    ],
    ids=[
        "the input's keys",
        "input series as target topology",
        "input topology as target series",
        "one key for both target objects",
        "another case",
        "another normalisation",
        "input topology as target run values",
        "one key for target series and run values",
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
    keys = build_handover_keys("handovers/run-7/solve")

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


class _WarningFramework(_FauxFramework):
    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        return (RunWarning(type="costly", detail=f"It cost {metadata[OBJECTIVE]}."),)


class _RaisingFramework(_FauxFramework):
    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        raise RuntimeError("a framework's own fault")


class _UnwritableFramework(_FauxFramework):
    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        return (RunWarning(type="costly", detail="caf\udce9"),)


@pytest.mark.parametrize(
    ("framework", "expected"),
    [
        (_WarningFramework(), (RunWarning(type="costly", detail="It cost 1500.0."),)),
        (_RaisingFramework(), ()),
        (_UnwritableFramework(), ()),
    ],
    ids=["warns", "raises", "unwritable"],
)
def test_a_handover_run_keeps_its_measurements_and_the_warnings_its_framework_lists(
    solving: _Solving,
    monkeypatch: pytest.MonkeyPatch,
    framework: Framework,
    expected: tuple[RunWarning, ...],
) -> None:
    # Arrange
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)

    # Act
    run = solving.runner.get_run(solving.runner.solve(HANDOVER_REQUEST))

    # Assert
    assert (run.objective, run.solve_seconds, run.warnings) == (1500.0, 2.5, expected)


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


class _FixOnSolveFramework(_FauxFramework):
    @property
    def methods(self) -> tuple[RunMethod, ...]:
        fixes = tuple(
            SolveOption(
                name=name,
                value_type=SolveOptionType.BOOLEAN,
                default=False,
                description="Fixes once the solve succeeds.",
                writes_inputs=True,
            )
            for name in ("fix_limits", "fix_profile", "fix_nothing")
        )
        return (
            RunMethod(
                name="optimize",
                label="Optimize",
                description="Solves it.",
                options=SolveOptions(options=fixes),
            ),
        )


class _FixOnSolveSolver(_DispatchingSolver):
    """Writes its dispatch beside the inputs a ticked fix changes, and records each such fix:
    ``fix_limits`` fixes ``p_max_pu`` to a constant, ``fix_profile`` replaces its series, and
    ``fix_nothing`` changes nothing, so it records nothing."""

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.requests.append(request)
        changed = Parameter(attribute="p_max_pu", values=(0.7,), value_kind=ValueKind.CONSTANT)
        recorded: dict[str, MetadataValue] = {}
        statics: list[dict[str, object]] = [
            {
                "component_type": "Generator",
                "component_name": "gas",
                **changed.model_dump(mode="json"),
            }
        ]
        series = {_GAS_P: (30.0, 40.0)}
        if request.params.get("fix_limits"):
            recorded[build_fix_applied_key("fix_limits")] = "limits"
        if request.params.get("fix_profile"):
            recorded[build_fix_applied_key("fix_profile")] = "profiles"
            statics = []
            series[_GAS_P_MAX_PU] = (0.5, 0.6)
        return write_solved_handover(
            request.output_handover,
            metadata={OBJECTIVE: 1500.0, **recorded},
            timesteps=TIMESTEPS,
            statics=statics,
            series=series,
        )


@pytest.fixture
def fixing_on_solve(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    space: HandoverSpace,
    input_handover: NetworkHandover,
    monkeypatch: pytest.MonkeyPatch,
) -> _Solving:
    framework = _FixOnSolveFramework()
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    return _solving(run_store, networks, projects, space, _FixOnSolveSolver())


class TestASolveThatFixesItsOptimaFromAHandoverIntoAHandover:
    def test_the_target_holds_the_changed_input_beside_the_results(
        self, fixing_on_solve: _Solving, space: HandoverSpace
    ) -> None:
        # Act
        fixing_on_solve.runner.solve(
            HANDOVER_REQUEST.model_copy(update={"solve_params": {"fix_limits": True}})
        )

        # Assert
        target = space.build_handover_from_record(TARGET_KEYS)
        topology = _read_topology(target)
        components = cast("list[dict[str, object]]", topology["components"])
        assert (components[0]["p_max_pu"], _read_rows(target), topology["status"]) == (
            0.7,
            {_GAS_P: [30.0, 40.0]},
            "succeeded",
        )

    def test_the_target_holds_a_replaced_input_series_beside_the_results(
        self, fixing_on_solve: _Solving, space: HandoverSpace
    ) -> None:
        # Act
        fixing_on_solve.runner.solve(
            HANDOVER_REQUEST.model_copy(update={"solve_params": {"fix_profile": True}})
        )

        # Assert
        target = space.build_handover_from_record(TARGET_KEYS)
        assert (_read_rows(target), _read_topology(target)["status"]) == (
            {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.5, 0.6]},
            "succeeded",
        )

    @pytest.mark.parametrize(
        "params", [{}, {"fix_nothing": True}], ids=["unticked", "ticked-and-not-recorded"]
    )
    def test_without_the_solver_s_record_the_target_keeps_the_parent_s_input(
        self, fixing_on_solve: _Solving, space: HandoverSpace, params: dict[str, object]
    ) -> None:
        # Act
        fixing_on_solve.runner.solve(HANDOVER_REQUEST.model_copy(update={"solve_params": params}))

        # Assert
        target = space.build_handover_from_record(TARGET_KEYS)
        assert _read_rows(target) == {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.1, 0.2]}
