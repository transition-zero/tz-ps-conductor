"""A year of hourly values crosses the object store without becoming Python objects.

``tracemalloc`` counts allocations through Python's own allocator and not the buffer of a
NumPy array, so it measures exactly the thing this work removes: one Python object for
each number.

The solver here writes its series inside DuckDB, so nothing it does is counted either.
A real PyPSA solve of 8,760 snapshots takes minutes, and the bound would then move
whenever HiGHS does.
"""

from __future__ import annotations

import tracemalloc
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import RunRequest, StorageConfig, build_solved_network_writer
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    OBJECTIVE,
    ComponentModel,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    JobStatus,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    Parameter,
    ProjectModel,
    RunInput,
    RunTarget,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import NetworkHandover, ObjectStore, SolverDependencies, SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor.dependencies import build_object_store, get_warehouse

pytestmark = [pytest.mark.slow, pytest.mark.memory]

SNAPSHOTS = 8_760
"""One year of hourly values, which is the size #208 §11 names."""

GENERATORS = 20

_VALUE_COUNT = SNAPSHOTS * GENERATORS
"""The input series carry this many numbers, and the solved series as many again."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_A_PYTHON_OBJECT_PER_NUMBER = _VALUE_COUNT * _BYTES_PER_PYTHON_FLOAT
"""5.6 MB, which is what one pass of the input numbers through Python costs. The old
path made two, because the solved numbers came back the same way."""

_BOUND = 3_000_000
"""Measured at about 1.3 MB, and it does not grow with the network: what it holds is the
document and the run's own bookkeeping. Read it against the figure above, which is why
the number is fixed rather than a fraction of the values.

Raise it only with a new measurement beside it. A bound that grows with the network is
the failure this test exists to catch."""

_BUS = "zone_1"


class _CopyingSolver:
    """Writes one solved series per generator, straight out of DuckDB.

    The rows are generated in the engine, so no number of the solve becomes a Python
    object here and the measurement reports the path rather than this stub.
    """

    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        handover = write_solved_handover(
            request.output_handover, metadata={OBJECTIVE: 1.0}, timesteps=_timesteps()
        )
        _write_a_solved_series_per_generator(handover)
        return handover


def _write_a_solved_series_per_generator(handover: NetworkHandover) -> None:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        connection.execute(f"COPY ({_EVERY_SOLVED_ROW}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")


_EVERY_SOLVED_ROW = (
    "SELECT 'Generator' AS component_type, "
    "'gen_' || component.index::VARCHAR AS component_name, "
    "'p' AS attribute, "
    "timestep.index::INTEGER AS timestep_index, "
    "1.0 AS value "
    f"FROM range({GENERATORS}) AS component(index), range({SNAPSHOTS}) AS timestep(index)"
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


def _timesteps() -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(SNAPSHOTS))


def _a_year_of_hourly_inputs() -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=_timesteps(),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for index in range(GENERATORS):
        _add_a_generator(network, index)
    return network


def _add_a_generator(network: NetworkModel, index: int) -> None:
    # Splatted rather than passed as keywords: ComponentModel carries its attributes
    # as extras, which a keyword call cannot express to the type checker.
    attributes: dict[str, Any] = {
        "component_type": "Generator",
        "name": f"gen_{index}",
        "bus": _BUS,
        "p_nom": 100.0,
    }
    generator = ComponentModel(**attributes)
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=tuple(0.5 for _ in range(SNAPSHOTS))),
        capable=frozenset({"p_max_pu"}),
    )


@pytest.fixture
def object_store(tmp_path: Path) -> ObjectStore:
    return build_object_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def runner(tmp_path: Path, object_store: ObjectStore) -> Runner:
    solvers = SolverRegistry(SolverDependencies(object_store))
    solvers.add_solver(_CopyingSolver())
    executor = _InlineExecutor()
    built = Runner(
        run_store=SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url),
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(
            object_store, build_solved_network_writer(StorageConfig(root_path=str(tmp_path)))
        ),
    )
    executor.bind(built.worker)
    return built


@pytest.fixture
def stored_year(tmp_path: Path) -> NetworkRef:
    """Storing the network does make a Python object per number, which is the write path
    of the API and not of a solve. The measurement starts after this."""
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    version = warehouse.networks.add(_a_year_of_hourly_inputs(), "create network")
    return NetworkRef(project="acme", name="baseline", version_id=version.version_id)


def test_a_year_of_hourly_values_is_solved_within_the_bound(
    runner: Runner, stored_year: NetworkRef
) -> None:
    # DuckDB's one-time import allocates, and the writers below import it lazily. Warmed
    # before the trace starts, or the bound would depend on what ran in this worker first.
    import duckdb  # noqa: F401

    tracemalloc.start()
    try:
        run_id = runner.solve(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=stored_year),
                target=NewVersionTarget(),
            )
        )
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    # Without this a solve that failed early would allocate nothing and pass.
    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)
    assert peak < _BOUND, f"peak {peak} bytes, bound {_BOUND}"


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


@pytest.fixture
def handover_year(stored_year: NetworkRef, object_store: ObjectStore) -> HandoverInput:
    """Written before the measurement starts, as a workflow's earlier step would."""
    keys = _build_keys("workflow-run/run-1/load")
    get_warehouse().networks.write_handover(
        NetworkKey(project=stored_year.project, name=stored_year.name),
        NetworkHandover.build_from_record(keys, object_store),
        stored_year.version_id or VersionId.LATEST,
    )
    return HandoverInput(framework=tz_ps_pypsa.FRAMEWORK_NAME, keys=keys)


def test_a_year_of_hourly_values_is_solved_into_a_handover_within_the_bound(
    runner: Runner, handover_year: HandoverInput
) -> None:
    import duckdb  # noqa: F401

    request = RunRequest(
        method="optimize",
        input=handover_year,
        target=HandoverTarget(keys=_build_keys("workflow-run/run-1/solve")),
    )
    tracemalloc.start()
    try:
        run_id = runner.solve(request)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)
    assert peak < _BOUND, f"peak {peak} bytes, bound {_BOUND}"


def test_the_bound_is_below_one_python_object_per_number() -> None:
    """Guards the bound above: raised past this figure it would pass with the old path."""
    assert _BOUND < _A_PYTHON_OBJECT_PER_NUMBER
