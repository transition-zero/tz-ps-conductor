"""The committed module that the proving workflow of milestone 8 compares against.

The Playwright journey builds the same workflow in the editor and compares the stored
code with this file. That half needs the save of milestone 4 and the run of milestone 5.
"""

from __future__ import annotations

from pathlib import Path

import tz_ps_pypsa  # noqa: F401  # registers the pypsa framework, which the test process does not discover
from tz_ps_testing.paths import REPOSITORY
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

PROVING_MODULE = REPOSITORY / "docs" / "examples" / "workflow" / "raise_gas.py"
STEP_MW = 20.0
MAX_PASSES = 10


def build_raise_gas() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=STEP_MW)
        .add_variable("max_passes", int, default=MAX_PASSES)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    "Generator",
                    "gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def test_the_fluent_api_writes_the_committed_proving_module(tmp_path: Path) -> None:
    written = tmp_path / "raise_gas.py"

    build_raise_gas().write(written)

    assert written.read_text() == PROVING_MODULE.read_text()


def test_the_committed_proving_module_reads_back_into_the_same_graph(tmp_path: Path) -> None:
    written = tmp_path / "raise_gas.py"

    Workflow.load_module(PROVING_MODULE).write(written)

    assert written.read_text() == PROVING_MODULE.read_text()
