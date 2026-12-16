"""Solve a year of hourly values and print the peak that ``tracemalloc`` traced.

Usage: ``solve_memory_child.py <root> <stored|handover>``. The warehouse reads its storage
from ``TZ_PS_CONDUCTOR_CONFIG``; the object store and the run store live under ``root``.
It prints one JSON object: ``peak``, ``status`` and ``outcome``.

The solver writes its series inside DuckDB, so nothing it does is counted. A real PyPSA
solve of 8,760 snapshots takes minutes, and the bound would then move whenever HiGHS does.
"""

from __future__ import annotations

import gc
import json
import sys
import tracemalloc
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import duckdb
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

SNAPSHOTS = 8_760
"""One year of hourly values, which is the size #208 §11 names."""

GENERATORS = 20

_PROJECT = "acme"

_BUS = "zone_1"

_EVERY_SOLVED_ROW = (
    "SELECT 'Generator' AS component_type, "
    "'gen_' || component.index::VARCHAR AS component_name, "
    "'p' AS attribute, "
    "timestep.index::INTEGER AS timestep_index, "
    "1.0 AS value "
    f"FROM range({GENERATORS}) AS component(index), range({SNAPSHOTS}) AS timestep(index)"
)


class _CopyingSolver:
    """The rows are generated in the engine, so no number of the solve becomes a Python
    object here and the measurement reports the path rather than this stub."""

    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        handover = write_solved_handover(
            request.output_handover, metadata={OBJECTIVE: 1.0}, timesteps=_timesteps()
        )
        with duckdb.connect() as connection:
            connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
            connection.execute(
                f"COPY ({_EVERY_SOLVED_ROW}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
            )
        return handover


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


def _timesteps() -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(SNAPSHOTS))


def _build_a_year_of_hourly_inputs(name: str) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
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


def _build_runner(root: Path, object_store: ObjectStore) -> Runner:
    storage = StorageConfig(root_path=str(root))
    solvers = SolverRegistry(SolverDependencies(object_store))
    solvers.add_solver(_CopyingSolver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=SqliteRunStore(storage.jobs_url),
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(object_store, build_solved_network_writer(storage)),
    )
    executor.bind(runner.worker)
    return runner


def _store_a_year(name: str) -> NetworkRef:
    """Storing the network does make a Python object per number, which is the write path
    of the API and not of a solve."""
    version = get_warehouse().networks.add(_build_a_year_of_hourly_inputs(name), "create")
    return NetworkRef(project=_PROJECT, name=name, version_id=version.version_id)


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


def _build_request(case: str, stored: NetworkRef, object_store: ObjectStore) -> RunRequest:
    if case == "stored":
        return RunRequest(
            method="optimize", input=StoredVersionInput(network=stored), target=NewVersionTarget()
        )
    keys = _build_keys(f"workflow-run/{stored.name}/load")
    get_warehouse().networks.write_handover(
        NetworkKey(project=stored.project, name=stored.name),
        NetworkHandover.build_from_record(keys, object_store),
        stored.version_id or VersionId.LATEST,
    )
    return RunRequest(
        method="optimize",
        input=HandoverInput(framework=tz_ps_pypsa.FRAMEWORK_NAME, keys=keys),
        target=HandoverTarget(keys=_build_keys(f"workflow-run/{stored.name}/solve")),
    )


def main(root: Path, case: str) -> None:
    """The warm-up solve pays once for the lazy imports and SQLAlchemy's compiled
    statements, which a cold process would otherwise count."""
    object_store = build_object_store(StorageConfig(root_path=str(root)))
    runner = _build_runner(root, object_store)
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    runner.solve(_build_request(case, _store_a_year("warm_up"), object_store))
    request = _build_request(case, _store_a_year("measured"), object_store)
    gc.collect()
    tracemalloc.start()
    try:
        run_id = runner.solve(request)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    printed = {
        "peak": peak,
        "status": runner.get_status(run_id).value,
        "outcome": str(runner.find_outcome(run_id)),
    }
    print(json.dumps(printed))


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2])
