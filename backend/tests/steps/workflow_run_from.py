from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from typing import Final

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, NetworkRef, StepRecord, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    build_raised_2032_workflow,
    build_ten_years_workflow,
    create_run_project,
    get_finished_run,
)
from tz_ps_workflow import WorkflowRun
from tz_ps_workflow.steps import SolveResult

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tests.support.workflow_run_from_child import save_ten_year_network
from tz_ps_conductor.dependencies import get_persistence

_LOAD: Final = ComponentKey(component_type="Load", name="demand")


@dataclass
class RunFromContext:
    base: NetworkRef | None = None
    earlier: WorkflowRun | None = None
    again: WorkflowRun | None = None
    solves_before: int = 0


@pytest.fixture
def run_from_context() -> RunFromContext:
    return RunFromContext()


def _get_earlier(context: RunFromContext) -> WorkflowRun:
    assert context.earlier is not None, "no earlier run"
    return context.earlier


def _get_again(context: RunFromContext) -> WorkflowRun:
    assert context.again is not None, "no run from a step"
    return context.again


def _count_solves() -> int:
    return get_persistence().run_store.read_count()


def _list_pass_rows(run: WorkflowRun, numbers: range) -> list[StepRecord]:
    rows = {record.step_key: record for record in run.list_step_statuses()}
    return [rows[f"years/{number}"] for number in numbers]


def _wait_for_passes(run: WorkflowRun, numbers: range) -> WorkflowRun:
    """Each pass solves once, so each solve gets the whole guard of ``wait_until``."""
    for number in numbers:
        wait_until(partial(_has_pass_ended, run, number), f"the end of 'years/{number}'")
    return get_finished_run(run, seconds=TIMEOUT_SECONDS)


def _has_pass_ended(run: WorkflowRun, number: int) -> bool:
    if run.get_status().status.is_terminal:
        return True
    rows = {record.step_key: record for record in run.list_step_statuses()}
    row = rows.get(f"years/{number}")
    return row is not None and row.finished_at is not None


def _read_solved_load(run: WorkflowRun, pass_number: int) -> float:
    result = run.get_step_output(f"years/{pass_number}/solve")
    assert isinstance(result, SolveResult)
    value = result.network.model.find_value(_LOAD, "p_set")
    assert isinstance(value, float)
    return value


@given("the ten-year network")
def _(run_from_context: RunFromContext) -> None:
    create_run_project()
    run_from_context.base = save_ten_year_network()


@given("the ten-years workflow ran to its end")
def _(run_from_context: RunFromContext) -> None:
    run = build_ten_years_workflow().run(project=RUN_PROJECT, base=run_from_context.base)
    run_from_context.earlier = _wait_for_passes(run, range(1, 11))
    assert run_from_context.earlier.get_status().status is WorkflowRunStatus.SUCCEEDED


@when(parsers.parse('the load of 2032 rises in the code, and the workflow runs from "{step_key}"'))
def _(run_from_context: RunFromContext, step_key: str) -> None:
    run_from_context.solves_before = _count_solves()
    run = build_raised_2032_workflow().run_from(_get_earlier(run_from_context), step_key)
    run_from_context.again = _wait_for_passes(run, range(8, 11))


@then(parsers.parse('the run from a step ends "{status}"'))
def _(run_from_context: RunFromContext, status: str) -> None:
    again = _get_again(run_from_context)
    assert again.get_status().status is WorkflowRunStatus(status), again.list_step_statuses()


@then(parsers.parse("the run from a step solved {count:d} times"))
def _(run_from_context: RunFromContext, count: int) -> None:
    assert _count_solves() - run_from_context.solves_before == count


@then(
    parsers.parse(
        'passes {first:d} to {last:d} of "years" read "reused", each from the earlier run'
    )
)
def _(run_from_context: RunFromContext, first: int, last: int) -> None:
    rows = _list_pass_rows(_get_again(run_from_context), range(first, last + 1))
    earlier_id = _get_earlier(run_from_context).run_id
    assert {(row.status, row.reused_from_run_id) for row in rows} == {
        (StepStatus.REUSED, earlier_id)
    }


@then(parsers.parse('passes {first:d} to {last:d} of "years" read "{status}"'))
def _(run_from_context: RunFromContext, first: int, last: int, status: str) -> None:
    rows = _list_pass_rows(_get_again(run_from_context), range(first, last + 1))
    assert {row.status for row in rows} == {StepStatus(status)}


@then(
    parsers.parse(
        'the solve of "years/{pass_number:d}" read {factor:g} times the load that the earlier '
        "run solved in that year"
    )
)
def _(run_from_context: RunFromContext, pass_number: int, factor: float) -> None:
    raised = _read_solved_load(_get_again(run_from_context), pass_number)
    earlier = _read_solved_load(_get_earlier(run_from_context), pass_number)
    assert raised == pytest.approx(factor * earlier)
