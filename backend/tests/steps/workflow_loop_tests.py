from __future__ import annotations

from typing import Any, Final

import numpy as np
import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import build_cut_gas_workflow, get_finished_run
from tz_ps_workflow import LoopBody, LoopInput, Output, PassNumber, Var, Workflow, WorkflowRun
from tz_ps_workflow.steps import Scale, SolveResult, load, solve, update_constraint

from tests.steps.workflow_runs import WorkflowRunContext
from tests.support.waits import TIMEOUT_SECONDS

# The wind network of tests/steps/workflow_constraints.py.
_PROJECT: Final = "Demo"
_NETWORK: Final = "wind"

_TOLERANCE_MWH: Final = 1e-6


def _build_fixed_passes() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(PassNumber() >= Var("passes"), value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )
    return (
        Workflow("fixed-passes")
        .add_network_variable("base", framework="pypsa")
        .add_variable("passes", int)
        .add_step("load", load, Var("base"))
        .add_loop_until("fixed-loop", body=body, max_passes=10)
    )


def _run_to_end(context: WorkflowRunContext, workflow: Workflow, **values: Any) -> None:
    run = workflow.run(project=_PROJECT, base=NetworkRef(project=_PROJECT, name=_NETWORK), **values)
    context.run = get_finished_run(run, seconds=TIMEOUT_SECONDS)


def _get_run(context: WorkflowRunContext) -> WorkflowRun:
    assert context.run is not None, "no workflow ran"
    return context.run


def _list_passes(context: WorkflowRunContext, loop_id: str) -> list[int]:
    keys = (record.step_key for record in _get_run(context).list_step_statuses())
    return sorted({int(key.split("/")[1]) for key in keys if key.startswith(f"{loop_id}/")})


def _calculate_gas_mwh(context: WorkflowRunContext, step_key: str) -> float:
    output = _get_run(context).get_step_output(step_key)
    assert isinstance(output, SolveResult), output
    dispatch = output.network.get_component_handle("Generator", "gas").find_value("p")
    assert isinstance(dispatch, np.ndarray), dispatch
    return float(dispatch.sum())


def _list_wind_mw(context: WorkflowRunContext, loop_id: str) -> list[float]:
    run = _get_run(context)
    passes = _list_passes(context, loop_id)
    values = [run.get_step_output(f"{loop_id}/{number}/wind-mw") for number in passes]
    assert all(isinstance(value, float) for value in values), values
    return [float(value) for value in values]  # type: ignore[arg-type]


@when(parsers.parse("the fixed-passes workflow runs to its end with {passes:d} passes"))
def _(workflow_run_context: WorkflowRunContext, passes: int) -> None:
    _run_to_end(workflow_run_context, _build_fixed_passes(), passes=passes)


@when(
    parsers.parse(
        "the cut-gas workflow runs to its end with a tolerance of {tolerance:g} and a pass limit "
        "of {limit:d}"
    )
)
def _(workflow_run_context: WorkflowRunContext, tolerance: float, limit: int) -> None:
    workflow = build_cut_gas_workflow()
    _run_to_end(workflow_run_context, workflow, tolerance=tolerance, max_passes=limit)


@then(parsers.parse('the solves of the passes of "{loop_id}" give {amounts} MWh of gas'))
def _(workflow_run_context: WorkflowRunContext, loop_id: str, amounts: str) -> None:
    expected = [float(amount) for amount in amounts.replace(" and ", ", ").split(", ")]
    passes = _list_passes(workflow_run_context, loop_id)
    solved = [
        _calculate_gas_mwh(workflow_run_context, f"{loop_id}/{number}/solve") for number in passes
    ]
    assert solved == pytest.approx(expected, abs=_TOLERANCE_MWH), solved


@then(
    parsers.parse(
        'the last pass of "{loop_id}" is pass {last:d}, the first whose wind capacity changes by '
        "less than {tolerance:g} from the pass before"
    )
)
def _(workflow_run_context: WorkflowRunContext, loop_id: str, last: int, tolerance: float) -> None:
    wind_mw = _list_wind_mw(workflow_run_context, loop_id)
    pairs = zip(wind_mw, wind_mw[1:], strict=False)
    changes = [abs(now - before) / before for before, now in pairs]
    assert len(wind_mw) == last, wind_mw
    assert [change < tolerance for change in changes] == [False] * (last - 2) + [True], wind_mw


@then(parsers.parse('the loop "{loop_id}" ran {count:d} passes'))
def _(workflow_run_context: WorkflowRunContext, loop_id: str, count: int) -> None:
    assert _list_passes(workflow_run_context, loop_id) == list(range(1, count + 1))
