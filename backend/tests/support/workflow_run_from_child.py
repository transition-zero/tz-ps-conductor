"""Child process for the recovery test of a run from a step: run the ten-years workflow to its
end, then run it from ``years/8`` after the design's change to the load of 2032, and block in
the solve of 2033, so the parent can kill this process there.

Run: python workflow_run_from_child.py <state_dir> <seconds>, where ``seconds`` is the
parent's ``TIMEOUT_SECONDS``, as this script cannot import ``tests``.

The composition root's solvers are replaced before the runtime starts, so each solve runs in
this process and notes the year that it solves.
"""

from __future__ import annotations

import sys
import time
from collections.abc import Callable
from pathlib import Path
from unittest.mock import patch

import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.solved_network import read_network_handover
from tz_ps_models import NetworkRef
from tz_ps_ports import NetworkHandover, ObjectStore, SolverDependencies, SolveRequest
from tz_ps_runner import SolverRegistry
from tz_ps_solver_pypsa import PyPSASolver
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    TEN_YEAR_GRID_MW,
    TEN_YEAR_GRID_PRICE,
    TEN_YEAR_LOAD_MW,
    build_raised_2032_workflow,
    build_ten_year_timesteps,
    build_ten_years_workflow,
    get_finished_run,
)

from tz_ps_conductor import dependencies
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

RUN_ID = "run_id.txt"
EARLIER_RUN_ID = "earlier_run_id.txt"
SOLVES = "solves.log"
SENTINEL = "solving.sentinel"
BLOCKED_YEAR = 2033
_ARMED = "armed"
_NETWORK = "ten-years"
_BLOCK_SECONDS = 600


class YearNotingSolver(PyPSASolver):
    """Notes each year that it solves, with the process that solved it. Once ``armed`` exists,
    it blocks in the solve of ``block_year``, which is ``None`` for a solver that never blocks."""

    def __init__(
        self, dependencies: SolverDependencies, state_dir: Path, label: str, block_year: int | None
    ) -> None:
        super().__init__(dependencies)
        self._state_dir = state_dir
        self._label = label
        self._block_year = block_year

    def solve(self, request: SolveRequest) -> NetworkHandover:
        year = _read_year(request.input_handover)
        with (self._state_dir / SOLVES).open("a", encoding="utf-8") as solves:
            solves.write(f"{self._label} {year}\n")
        if year == self._block_year and (self._state_dir / _ARMED).exists():
            (self._state_dir / SENTINEL).write_text("solving", encoding="utf-8")
            time.sleep(_BLOCK_SECONDS)
        return super().solve(request)


def build_year_noting_solvers(
    state_dir: Path, label: str, block_year: int | None
) -> Callable[[StorageConfig, ObjectStore], SolverRegistry]:
    def build(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
        solver_dependencies = dependencies.build_solver_dependencies(storage, object_store)
        solvers = SolverRegistry(solver_dependencies)
        solvers.add_solver(YearNotingSolver(solver_dependencies, state_dir, label, block_year))
        return solvers

    return build


def _read_year(handover: NetworkHandover) -> int:
    limits = dependencies.get_config(StorageConfig).duckdb_limits
    return int(read_network_handover(handover, limits).timesteps[0][:4])


def save_ten_year_network(*, project: str = RUN_PROJECT, name: str = _NETWORK) -> NetworkRef:
    """Three hours of each year, so each year's solve is short. The project must exist."""
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = project
    network.timesteps = build_ten_year_timesteps()
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=TEN_YEAR_LOAD_MW)
    network.add_component(
        "Generator", "grid", bus="bus", p_nom=TEN_YEAR_GRID_MW, marginal_cost=TEN_YEAR_GRID_PRICE
    )
    network.save(title="v1")
    return NetworkRef(project=project, name=name)


def main(state_dir: Path, seconds: float) -> None:
    solvers = build_year_noting_solvers(state_dir, "child", BLOCKED_YEAR)
    with patch.object(dependencies, "build_solvers", solvers):
        Project.create(RUN_PROJECT)
        base = save_ten_year_network()
        earlier = build_ten_years_workflow().run(project=RUN_PROJECT, base=base)
        get_finished_run(earlier, seconds=seconds)
        (state_dir / EARLIER_RUN_ID).write_text(earlier.run_id, encoding="utf-8")
        (state_dir / _ARMED).touch()
        again = build_raised_2032_workflow().run_from(earlier, "years/8")
        (state_dir / RUN_ID).write_text(again.run_id, encoding="utf-8")
        time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]), float(sys.argv[2]))
