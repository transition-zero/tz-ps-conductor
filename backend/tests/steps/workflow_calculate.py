from __future__ import annotations

from typing import Final

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import DerivedValue, NetworkRef, VersionId
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import Output, Var, Workflow
from tz_ps_workflow.steps import calculate, load, save, solve

from tests.steps.workflow_constraints import WorkflowConstraintContext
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


def _calculate_on_version(expression: str, version_id: VersionId | None) -> float:
    derived_value = DerivedValue(name="checked", expression=expression)
    results = Project.get(_PROJECT).calculate_derived_values(
        _NETWORK, version_id=version_id, derived_values=[derived_value]
    )
    cells = results.results[0].cells
    assert cells is not None, results.results[0].problem
    return float(cells.values[0, 0])


@then(
    parsers.parse(
        "the step \"calculate\" gives what the derived value '{expression}' gives on the saved "
        "version of the wind network"
    )
)
def _(workflow_run_context: WorkflowRunContext, expression: str) -> None:
    assert _get_calculated(workflow_run_context) == _calculate_on_version(expression, None)


@then(
    parsers.parse(
        "the step \"calculate\" gives what the derived value '{expression}' gives on the version "
        "that the solve outside a workflow wrote"
    )
)
def _(
    workflow_run_context: WorkflowRunContext,
    workflow_constraint_context: WorkflowConstraintContext,
    expression: str,
) -> None:
    solved_outside = workflow_constraint_context.solved_outside
    assert solved_outside is not None, "the network was not solved outside a workflow"
    calculated = _calculate_on_version(expression, solved_outside.version)
    assert _get_calculated(workflow_run_context) == pytest.approx(calculated, abs=_TOLERANCE)
