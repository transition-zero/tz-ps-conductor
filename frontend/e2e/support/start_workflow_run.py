"""Starts the workflow of milestone 1 in the storage that TZ_PS_COMPOSER_CONFIG names,
prints the run id as soon as the run is recorded, and ends when the run ends."""

import argparse
import asyncio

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

MAX_PASSES = 10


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
        .add_variable("max_passes", int, default=MAX_PASSES)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until("raise-loop", max_passes=Var("max_passes"), body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


# The journey reads the id from the first line while the run goes on.
async def run_to_its_end(arguments: argparse.Namespace) -> None:
    run = build_raise_gas().run(
        project=arguments.project,
        base=NetworkRef(project=arguments.project, name=arguments.network),
        max_passes=arguments.max_passes,
    )
    print(run.run_id, flush=True)
    await run


def read_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("project")
    parser.add_argument("network")
    parser.add_argument("--max-passes", type=int, default=MAX_PASSES)
    return parser.parse_args()


if __name__ == "__main__":
    asyncio.run(run_to_its_end(read_arguments()))
