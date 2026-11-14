"""The steps here share ``workflow_run_context`` with workflow_runs.py, whose Given saves the
proving network, and ``lifecycle_context`` with api_lifecycle.py for the read over HTTP."""

from __future__ import annotations

from typing import Final

from pytest_bdd import parsers, then, when
from tz_ps_models import NetworkRef, StepRecord, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import (
    BranchBody,
    BranchStart,
    BranchValue,
    Output,
    Report,
    ReportRow,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import (
    ComponentResult,
    Objective,
    Set,
    build_report,
    load,
    read_results,
    solve,
    update_component,
)

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.framework_description import _send
from tests.steps.workflow_runs import WorkflowRunContext, _get_run

_PROJECT: Final = "Demo"
_NETWORK: Final = "short-of-supply"
_RUN_SECONDS: Final = 300.0


def build_gas_sweep(capacities: tuple[float, ...]) -> Workflow:
    """One branch for each gas capacity: the branch sets it, solves, and reads the cost."""
    body = (
        BranchBody()
        .add_step(
            "set-gas",
            update_component,
            BranchStart(),
            "Generator",
            "gas",
            p_nom=Set(BranchValue("gas_mw")),
        )
        .add_step("solve", solve)
        .add_step(
            "sizes",
            read_results,
            gas_mw=ComponentResult(component_type="Generator", name="gas", attribute="p_nom"),
            cost_eur=Objective(),
        )
    )
    return (
        Workflow("gas-sweep")
        .add_network_variable("base", framework="pypsa")
        .add_variable("max_parallel", int, default=2)
        .add_step("load", load, Var("base"))
        .add_branches(
            "sweep", over={"gas_mw": capacities}, max_parallel=Var("max_parallel"), body=body
        )
        .add_step("table", build_report, Output("sweep"))
    )


@when(
    parsers.parse(
        "the gas sweep of {first:g}, {second:g}, {third:g} and {fourth:g} MW runs to its end"
    )
)
def _(
    workflow_run_context: WorkflowRunContext,
    first: float,
    second: float,
    third: float,
    fourth: float,
) -> None:
    workflow = build_gas_sweep((first, second, third, fourth))
    base = NetworkRef(project=_PROJECT, name=_NETWORK)
    workflow_run_context.run = get_finished_run(
        workflow.run(project=_PROJECT, base=base), seconds=_RUN_SECONDS
    )


@then(parsers.parse('the workflow run ends "{status}"'))
def _(workflow_run_context: WorkflowRunContext, status: str) -> None:
    state = _get_run(workflow_run_context).get_status()
    assert state.status is WorkflowRunStatus(status), state


@then("the branches of the run read")
def _(workflow_run_context: WorkflowRunContext, datatable: list[list[str]]) -> None:
    rows = {
        record.step_key: record
        for record in _get_run(workflow_run_context).list_step_statuses()
        if record.step_key.count("/") == 1
    }
    read = [[key, _read_gas_mw(rows[key]), rows[key].status.value] for key in sorted(rows)]
    assert read == [[cell.strip() for cell in line] for line in datatable[1:]]


def _read_gas_mw(record: StepRecord) -> str:
    item = record.item
    assert isinstance(item, dict)
    return str(item["gas_mw"])


@then(parsers.parse('the branch "{branch_key}" failed because its solve was infeasible'))
def _(workflow_run_context: WorkflowRunContext, branch_key: str) -> None:
    rows = {
        record.step_key: record for record in _get_run(workflow_run_context).list_step_statuses()
    }
    branch = rows[branch_key]
    assert branch.status is StepStatus.FAILED
    assert branch.error_message is not None and "infeasible" in branch.error_message


def _read_report(workflow_run_context: WorkflowRunContext, step_key: str) -> Report:
    return _get_run(workflow_run_context).get_report(step_key)


@then(parsers.parse('the report of "{step_key}" holds {count:d} rows'))
def _(workflow_run_context: WorkflowRunContext, step_key: str, count: int) -> None:
    assert len(_read_report(workflow_run_context, step_key).rows) == count


@then(parsers.parse('the report row "{row_key}" holds the status "{status}" and no value'))
def _(workflow_run_context: WorkflowRunContext, row_key: str, status: str) -> None:
    row = _get_report_row(workflow_run_context, row_key)
    assert (row.status, dict(row.values)) == (status, {})


@then(parsers.parse('the report row "{row_key}" holds the cost {cost:g} EUR'))
def _(workflow_run_context: WorkflowRunContext, row_key: str, cost: float) -> None:
    assert _get_report_row(workflow_run_context, row_key).values["cost_eur"] == cost


def _get_report_row(workflow_run_context: WorkflowRunContext, row_key: str) -> ReportRow:
    report = _read_report(workflow_run_context, "table")
    return next(row for row in report.rows if row.row_key == row_key)


@when(parsers.parse('the report of "{step_key}" of that run is read over the API'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    step_key: str,
) -> None:
    run_id = _get_run(workflow_run_context).run_id
    _send(lifecycle_context, f"/api/workflow-runs/{run_id}/report?step={step_key}")


@then(
    parsers.parse(
        'the report over the API holds {count:d} rows, and the row "{row_key}" holds no value'
    )
)
def _(lifecycle_context: LifecycleContext, count: int, row_key: str) -> None:
    body = _body(lifecycle_context)
    assert len(body["rows"]) == count
    failed = next(row for row in body["rows"] if row["row_key"] == row_key)
    assert failed["values"] == {}
