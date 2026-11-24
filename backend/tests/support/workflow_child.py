"""Child process for the workflow recovery tests: run the proving workflow, and block in the
solve of the pass whose gas capacity is ``block_at_mw``, so the parent can kill this process
there.

Run: python workflow_child.py <state_dir> <block_at_mw>

The composition root's solvers are replaced before the runtime starts, so each solve runs in
this process and notes the gas capacity that it solves.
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
from tz_ps_models import ComponentKey, NetworkRef
from tz_ps_ports import NetworkHandover, ObjectStore, SolverDependencies, SolveRequest
from tz_ps_runner import SolverRegistry
from tz_ps_solver_pypsa import PyPSASolver
from tz_ps_testing.workflow_runs import RUN_PROJECT
from tz_ps_testing.workflow_steps import tally_recomputed, tally_recorded
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

from tz_ps_conductor import dependencies
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

RUN_ID = "run_id.txt"
SOLVES = "solves.log"
TALLY = "tally.log"
SENTINEL = "solving.sentinel"
_HOURS = 24
_BLOCK_SECONDS = 600
_GAS = ComponentKey(component_type="Generator", name="gas")


class NotingSolver(PyPSASolver):
    """Notes each gas capacity that it solves, with the process that solved it, and blocks
    in the solve of ``block_at_mw``."""

    def __init__(
        self, dependencies: SolverDependencies, state_dir: Path, label: str, block_at_mw: float
    ) -> None:
        super().__init__(dependencies)
        self._state_dir = state_dir
        self._label = label
        self._block_at_mw = block_at_mw

    def solve(self, request: SolveRequest) -> NetworkHandover:
        gas_mw = _read_gas_mw(request.input_handover)
        with (self._state_dir / SOLVES).open("a", encoding="utf-8") as solves:
            solves.write(f"{self._label} {gas_mw}\n")
        if gas_mw == self._block_at_mw:
            (self._state_dir / SENTINEL).write_text("solving", encoding="utf-8")
            time.sleep(_BLOCK_SECONDS)
        return super().solve(request)


def build_noting_solvers(
    state_dir: Path, label: str, block_at_mw: float
) -> Callable[[StorageConfig, ObjectStore], SolverRegistry]:
    def build(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
        solver_dependencies = dependencies.build_solver_dependencies(storage, object_store)
        solvers = SolverRegistry(solver_dependencies)
        solvers.add_solver(NotingSolver(solver_dependencies, state_dir, label, block_at_mw))
        return solvers

    return build


def _read_gas_mw(handover: NetworkHandover) -> object:
    limits = dependencies.get_config(StorageConfig).duckdb_limits
    return read_network_handover(handover, limits).find_value(_GAS, "p_nom")


def save_short_of_supply() -> NetworkRef:
    Project.create("Demo")
    network = Network(name="short-of-supply", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == 18) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component("Generator", "gas", bus="bus", p_nom=30.0, marginal_cost=50.0)
    network.save(title="v1")
    return NetworkRef(project="Demo", name="short-of-supply")


def build_tallied_raise_gas() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
        )
    )
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("tally", str)
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
        .add_step("recorded", tally_recorded, path=Var("tally"))
        .add_step("recomputed", tally_recomputed, path=Var("tally"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until("raise-loop", max_passes=10, body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def main(state_dir: Path, block_at_mw: float) -> None:
    solvers = build_noting_solvers(state_dir, "child", block_at_mw)
    with patch.object(dependencies, "build_solvers", solvers):
        base = save_short_of_supply()
        run = build_tallied_raise_gas().run(
            project=RUN_PROJECT, base=base, tally=str(state_dir / TALLY)
        )
        (state_dir / RUN_ID).write_text(run.run_id, encoding="utf-8")
        time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]), float(sys.argv[2]))
