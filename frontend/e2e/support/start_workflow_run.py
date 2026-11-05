"""Runs the workflow of milestone 1 in the storage that TZ_PS_COMPOSER_CONFIG names, and
prints the run id once the run ends."""

import asyncio
import sys

from tz_ps_models import NetworkRef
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


def build_raise_gas() -> Workflow:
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
        .add_variable("base", NetworkRef)
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until("raise-loop", max_passes=Var("max_passes"), body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


async def run_to_its_end(project: str, network: str) -> str:
    run = build_raise_gas().run(project=project, base=NetworkRef(project=project, name=network))
    await run
    return run.run_id


if __name__ == "__main__":
    print(asyncio.run(run_to_its_end(sys.argv[1], sys.argv[2])))
