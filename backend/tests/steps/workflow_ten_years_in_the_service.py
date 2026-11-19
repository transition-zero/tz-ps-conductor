"""The proving workflow of milestone 2, run through the HTTP API.

#817 asks that a run in the service give the answer the run from a notebook gives. The two
runs here are of one workflow on two networks built the same way, because a run pins its
network's current version and the first run's save would move it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Final

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_models import ComponentKey, NetworkRef
from tz_ps_testing.workflow_runs import build_ten_years_workflow, get_finished_run
from tz_ps_workflow import WorkflowRun, get_workflow_run
from tz_ps_workflow.steps import SolveResult

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Network, Project

_PROJECT: Final = "Demo"

_WORKFLOW: Final = "ten-years"

_YEARS: Final = range(2025, 2035)

_HOURS: Final = 3

_LOAD_MW: Final = 100.0

_GRID_MW: Final = 200.0

_GRID_PRICE: Final = 50.0

_LOAD: Final = ComponentKey(component_type="Load", name="demand")

_LIVE: Final = ("queued", "running")


@dataclass
class TenYearRunContext:
    run_id: str = ""
    answers: dict[str, list[tuple[float, float | None]]] = field(default_factory=dict)


@pytest.fixture
def ten_year_run_context() -> TenYearRunContext:
    return TenYearRunContext()


def _save_ten_year_network(name: str) -> None:
    """Three hours of each year, so a solve is short, as the recovery tests build it."""
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = tuple(
        f"{year}-01-01T{hour:02d}:00" for year in _YEARS for hour in range(_HOURS)
    )
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=_LOAD_MW)
    network.add_component("Generator", "grid", bus="bus", p_nom=_GRID_MW, marginal_cost=_GRID_PRICE)
    network.save(title="v1")


@given(parsers.parse('the ten-year networks "{first}" and "{second}" in project "{project}"'))
def _(first: str, second: str, project: str) -> None:
    Project.create(project)
    for name in (first, second):
        _save_ten_year_network(name)


@given(parsers.parse('the proving workflow of milestone 2 is stored in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    form = build_workflow_form(build_ten_years_workflow()._graph).model_dump(mode="json")
    answered = _client(lifecycle_context).post(
        f"/api/projects/{project}/workflows",
        json={"title": "Solve the data centre one year at a time", "workflow": form},
    )
    assert answered.status_code == 201, answered.text


@when(parsers.parse('the ten-year workflow runs through the HTTP API on "{network}" to its end'))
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
        'the same ten-year workflow runs through the fluent API on "{network}" to its end'
    )
)
def _(ten_year_run_context: TenYearRunContext, network: str) -> None:
    base = NetworkRef(project=_PROJECT, name=network)
    run = get_finished_run(
        build_ten_years_workflow().run(project=_PROJECT, base=base), seconds=TIMEOUT_SECONDS
    )
    assert str(run.get_status()) == "succeeded", run.get_status()
    ten_year_run_context.answers["notebook"] = _read_each_year(run)


def _read_each_year(run: WorkflowRun) -> list[tuple[float, float | None]]:
    """The load each year solved with, and the objective the solve answered. A step output
    has no HTTP route of its own until milestone 7, so both runs are read the same way, in
    this process."""
    years = []
    for number in range(1, len(_YEARS) + 1):
        result = run.get_step_output(f"years/{number}/solve")
        assert isinstance(result, SolveResult)
        load = result.network.model.find_value(_LOAD, "p_set")
        assert isinstance(load, float)
        years.append((load, result.objective))
    return years


@then("the ten-year run in the service gives the answer the run from the notebook gives")
def _(ten_year_run_context: TenYearRunContext) -> None:
    answers = ten_year_run_context.answers

    assert answers["service"] == answers["notebook"], answers


@then("the run in the service solved all ten years")
def _(ten_year_run_context: TenYearRunContext) -> None:
    years = ten_year_run_context.answers["service"]

    assert len(years) == len(_YEARS)
    # Two runs that both answered no objective would compare equal above while proving
    # that no year solved.
    assert all(objective is not None for _load, objective in years), years
