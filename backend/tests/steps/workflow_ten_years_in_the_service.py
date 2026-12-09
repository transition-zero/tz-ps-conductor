"""#817 asks that a run in the service give the answer a run from a notebook gives."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Final

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, NetworkRef
from tz_ps_testing.workflow_runs import (
    TEN_YEAR_YEARS,
    TEN_YEARS_TITLE,
    build_ten_year_timesteps_of,
    build_ten_years_workflow,
    get_finished_run,
    save_ten_year_network,
)
from tz_ps_workflow import WorkflowRun, get_workflow_run
from tz_ps_workflow.steps import SolveResult

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.stored_workflows import build_stored_form
from tests.steps.workflow_runs_over_http import start_run_over_http, wait_for_the_run_to_end
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import Project

_WORKFLOW: Final = "ten-years"

_LOAD: Final = ComponentKey(component_type="Load", name="demand")


@dataclass(frozen=True)
class SolvedYear:
    timesteps: tuple[str, ...]
    load_mw: float
    objective: float | None


@dataclass
class TenYearRunContext:
    project: str = ""
    run_id: str = ""
    answers: dict[str, list[SolvedYear]] = field(default_factory=dict)


@pytest.fixture
def ten_year_run_context() -> TenYearRunContext:
    return TenYearRunContext()


@given(parsers.parse('the ten-year networks "{first}" and "{second}" in project "{project}"'))
def _(ten_year_run_context: TenYearRunContext, first: str, second: str, project: str) -> None:
    ten_year_run_context.project = project
    Project.create(project)
    for name in (first, second):
        save_ten_year_network(project=project, name=name)


@given(parsers.parse('the proving workflow of milestone 2 is stored in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    answered = _client(lifecycle_context).post(
        f"/api/projects/{project}/workflows",
        json={
            "title": TEN_YEARS_TITLE,
            "workflow": build_stored_form(build_ten_years_workflow()),
        },
    )
    assert answered.status_code == 201, answered.text


@when(parsers.parse('the ten-years workflow runs through the HTTP API on "{network}" to its end'))
def _(
    lifecycle_context: LifecycleContext,
    ten_year_run_context: TenYearRunContext,
    network: str,
) -> None:
    started = start_run_over_http(
        lifecycle_context, network, project=ten_year_run_context.project, workflow=_WORKFLOW
    )
    run_id = started["id"]
    ten_year_run_context.run_id = run_id

    ended = wait_for_the_run_to_end(lifecycle_context, run_id)
    assert ended["status"] == "succeeded", ended
    ten_year_run_context.answers["service"] = _read_each_year(get_workflow_run(run_id))


@when(
    parsers.parse(
        'the same ten-years workflow runs through the fluent API on "{network}" to its end'
    )
)
def _(ten_year_run_context: TenYearRunContext, network: str) -> None:
    project = ten_year_run_context.project
    base = NetworkRef(project=project, name=network)
    run = get_finished_run(
        build_ten_years_workflow().run(project=project, base=base), seconds=TIMEOUT_SECONDS
    )
    assert str(run.get_status()) == "succeeded", run.get_status()
    ten_year_run_context.answers["notebook"] = _read_each_year(run)


def _read_each_year(run: WorkflowRun) -> list[SolvedYear]:
    """A step output has no HTTP route of its own, so both runs are read in this process."""
    years = []
    for number in range(1, len(TEN_YEAR_YEARS) + 1):
        result = run.get_step_output(f"years/{number}/solve")
        assert isinstance(result, SolveResult)
        load = result.network.model.find_value(_LOAD, "p_set")
        assert isinstance(load, float)
        years.append(
            SolvedYear(
                timesteps=tuple(result.network.model.timesteps),
                load_mw=load,
                objective=result.objective,
            )
        )
    return years


@then("the ten-year run in the service gives the answer the run from the notebook gives")
def _(ten_year_run_context: TenYearRunContext) -> None:
    answers = ten_year_run_context.answers

    assert answers["service"] == answers["notebook"], answers


@then("the run in the service solved all ten years")
def _(ten_year_run_context: TenYearRunContext) -> None:
    years = ten_year_run_context.answers["service"]

    expected = [build_ten_year_timesteps_of(year) for year in TEN_YEAR_YEARS]
    assert [solved.timesteps for solved in years] == expected, years
    # Two runs that both answered no objective would compare equal above.
    assert all(solved.objective is not None for solved in years), years
