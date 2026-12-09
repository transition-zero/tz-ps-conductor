from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import calculate_component_count, remove_components
from tz_ps_workflow import BranchBody, BranchResults, BranchStart, BranchValue, Var, Workflow
from tz_ps_workflow.steps import load

from tz_ps_conductor.network import Network

_HOURS = 24
_GENERATORS = ("gas-1", "gas-2", "gas-3")
_DOOMED = ("gas-1", "gas-2")


def _save_three_generators() -> None:
    network = Network(name="three-generators", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = RUN_PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    for name in _GENERATORS:
        network.add_component("Generator", name, bus="bus", p_nom=10.0, marginal_cost=50.0)
    network.save(title="v1")


def _build_remove_one_generator() -> BranchBody:
    return (
        BranchBody()
        .add_step("remove", remove_components, BranchStart(), "Generator", BranchValue("doomed"))
        .add_step("count", calculate_component_count, component_type="Generator")
    )


@pytest.mark.usefixtures("isolated_home", "run_project")
def test_each_branch_starts_from_the_start_and_not_from_what_another_branch_left() -> None:
    """One worker runs the branches one after the other, so a shared start would leave the
    second branch counting what the first branch removed as well."""
    # Arrange
    _save_three_generators()
    workflow = (
        Workflow("remove-sweep")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_branches(
            "sweep",
            over={"doomed": _DOOMED},
            max_parallel=1,
            body=_build_remove_one_generator(),
        )
    )

    # Act
    run = get_finished_run(
        workflow.run(
            project=RUN_PROJECT, base=NetworkRef(project=RUN_PROJECT, name="three-generators")
        )
    )

    # Assert
    results = run.get_step_output("sweep")
    assert isinstance(results, BranchResults)
    assert [outcome.output for outcome in results.outcomes] == [len(_GENERATORS) - 1] * len(_DOOMED)
