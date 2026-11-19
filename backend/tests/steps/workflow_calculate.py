from __future__ import annotations

from typing import Final

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import DerivedValue, NetworkRef
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import Output, Var, Workflow
from tz_ps_workflow.steps import calculate, load, save, solve

from tests.steps.workflow_runs import WorkflowRunContext
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.project import Project

# The wind network of tests/steps/workflow_constraints.py.
_PROJECT: Final = "Demo"
_NETWORK: Final = "wind"

_CALCULATE: Final = "calculate"
_TOLERANCE: Final = 1e-6


def _build_calculation(expression: str) -> Workflow:
    return (
        Workflow("calculation")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step(_CALCULATE, calculate, Output("solve").network, expression=expression)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _get_calculated(context: WorkflowRunContext) -> float:
    assert context.run is not None, "no workflow ran"
    output = context.run.get_step_output(_CALCULATE)
    assert isinstance(output, float), output
    return output


@when(
    parsers.parse(
        "the calculation workflow runs to its end, which solves the wind network, calculates "
        "'{expression}' and saves the solved network"
    )
)
def _(workflow_run_context: WorkflowRunContext, expression: str) -> None:
    run = _build_calculation(expression).run(
        project=_PROJECT, base=NetworkRef(project=_PROJECT, name=_NETWORK)
    )
    workflow_run_context.run = get_finished_run(run, seconds=TIMEOUT_SECONDS)


@then(parsers.parse('the step "calculate" gives {number:g}'))
def _(workflow_run_context: WorkflowRunContext, number: float) -> None:
    calculated = _get_calculated(workflow_run_context)
    assert calculated == pytest.approx(number, abs=_TOLERANCE), calculated


@then(
    parsers.parse(
        "the step \"calculate\" gives what the derived value '{expression}' gives on the saved "
        "version of the wind network"
    )
)
def _(workflow_run_context: WorkflowRunContext, expression: str) -> None:
    derived_value = DerivedValue(name="checked", expression=expression)
    saved = Project.get(_PROJECT).calculate_derived_values(_NETWORK, derived_values=[derived_value])
    cells = saved.results[0].cells
    assert cells is not None, saved.results[0].problem
    assert _get_calculated(workflow_run_context) == float(cells.values[0, 0])
