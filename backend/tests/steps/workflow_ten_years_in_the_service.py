"""#817 asks that a run in the service give the answer a run from a notebook gives."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Final

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, NetworkRef
from tz_ps_testing.workflow_runs import (
    TEN_YEAR_HOURS,
    TEN_YEAR_YEARS,
    build_ten_years_workflow,
    get_finished_run,
)
from tz_ps_workflow import WorkflowRun, get_workflow_run
from tz_ps_workflow.steps import SolveResult

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.stored_workflows import TEN_YEARS_TITLE, build_stored_form
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tests.support.workflow_run_from_child import save_ten_year_network
from tz_ps_conductor import Project

_PROJECT: Final = "Demo"

_WORKFLOW: Final = "ten-years"

_LOAD: Final = ComponentKey(component_type="Load", name="demand")

_LIVE: Final = ("queued", "running")


@dataclass(frozen=True)
class SolvedYear:
    year: int
    timestep_count: int
    load_mw: float
    objective: float | None


@dataclass
class TenYearRunContext:
    run_id: str = ""
    answers: dict[str, list[SolvedYear]] = field(default_factory=dict)


@pytest.fixture
def ten_year_run_context() -> TenYearRunContext:
    return TenYearRunContext()


@given(parsers.parse('the ten-year networks "{first}" and "{second}" in project "{project}"'))
def _(first: str, second: str, project: str) -> None:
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
    client = _client(lifecycle_context)
    answered = client.post(
        f"/api/projects/{_PROJECT}/workflows/{_WORKFLOW}/runs",
        json={"values": {"base": {"project": _PROJECT, "name": network}}},
    )
    assert answered.status_code == 202, answered.text
    run_id = answered.json()["id"]
    ten_year_run_context.run_id = run_id

    def has_ended() -> bool:
        return client.get(f"/api/workflow-runs/{run_id}").json()["status"] not in _LIVE

    wait_until(has_ended, "the ten-year workflow run to end")
    ended = client.get(f"/api/workflow-runs/{run_id}").json()
    assert ended["status"] == "succeeded", ended
    ten_year_run_context.answers["service"] = _read_each_year(get_workflow_run(run_id))


@when(
    parsers.parse(
        'the same ten-years workflow runs through the fluent API on "{network}" to its end'
    )
)
def _(ten_year_run_context: TenYearRunContext, network: str) -> None:
    base = NetworkRef(project=_PROJECT, name=network)
    run = get_finished_run(
        build_ten_years_workflow().run(project=_PROJECT, base=base), seconds=TIMEOUT_SECONDS
    )
    assert str(run.get_status()) == "succeeded", run.get_status()
    ten_year_run_context.answers["notebook"] = _read_each_year(run)


def _read_each_year(run: WorkflowRun) -> list[SolvedYear]:
    """A step output has no HTTP route of its own, so both runs are read in this process."""
    years = []
    for number in range(1, len(TEN_YEAR_YEARS) + 1):
        result = run.get_step_output(f"years/{number}/solve")
        assert isinstance(result, SolveResult)
        timesteps = result.network.model.timesteps
        load = result.network.model.find_value(_LOAD, "p_set")
        assert isinstance(load, float)
        years.append(
            SolvedYear(
                year=int(timesteps[0][:4]),
                timestep_count=len(timesteps),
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

    assert [solved.year for solved in years] == list(TEN_YEAR_YEARS), years
    assert [solved.timestep_count for solved in years] == [TEN_YEAR_HOURS] * len(years), years
    # Two runs that both answered no objective would compare equal above.
    assert all(solved.objective is not None for solved in years), years
