"""The proving workflow of milestone 1, run through the HTTP API.

#817 asks that a run in the service give the answer the run from a notebook gives. The two
runs here are of one workflow on two networks built the same way, because a run pins its
network's current version and the first run's save would move it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Final

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_models import ComponentKey, NetworkRef
from tz_ps_testing.workflow_runs import build_raise_gas_workflow, get_finished_run
from tz_ps_workflow import Var, Workflow
from tz_ps_workflow.steps import load

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Network, Project

_PROJECT: Final = "Demo"

_WORKFLOW: Final = "raise-gas"

_HOURS: Final = 24

_PEAK_HOUR: Final = 18

_GAS_PRICE: Final = 50.0

_FIRST_GAS_MW: Final = 30.0

_GAS: Final = ComponentKey(component_type="Generator", name="gas")

_LIVE: Final = ("queued", "running")

_ADDED_STEP: Final = "load-again"


@dataclass
class HttpWorkflowRunContext:
    run_id: str = ""
    version_of_the_run: str = ""
    version_after_the_edit: str = ""
    answers: dict[str, dict[str, Any]] = field(default_factory=dict)


@pytest.fixture
def http_workflow_run_context() -> HttpWorkflowRunContext:
    return HttpWorkflowRunContext()


def _save_proving_network(name: str) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == _PEAK_HOUR) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component(
        "Generator", "gas", bus="bus", p_nom=_FIRST_GAS_MW, marginal_cost=_GAS_PRICE
    )
    network.save(title="v1")


def _read_answer(name: str) -> dict[str, Any]:
    """What a run leaves on the network: the gas it raised to, and the objective."""
    solved = Project.get(_PROJECT).get_results(name)
    return {
        "gas_mw": solved.model.find_value(_GAS, "p_nom"),
        "status": solved.model.status.value,
        "objective": solved.objective,
    }


def _start(lifecycle_context: LifecycleContext, network: str) -> dict[str, Any]:
    answered = _client(lifecycle_context).post(
        f"/api/projects/{_PROJECT}/workflows/{_WORKFLOW}/runs",
        json={"values": {"base": {"project": _PROJECT, "name": network}}},
    )
    assert answered.status_code == 202, answered.text
    started: dict[str, Any] = answered.json()
    return started


def _wait_for_the_end(lifecycle_context: LifecycleContext, run_id: str) -> dict[str, Any]:
    client = _client(lifecycle_context)

    def has_ended() -> bool:
        return client.get(f"/api/workflow-runs/{run_id}").json()["status"] not in _LIVE

    wait_until(has_ended, "the workflow run to end")
    ended: dict[str, Any] = client.get(f"/api/workflow-runs/{run_id}").json()
    return ended


@given(parsers.parse('the proving networks "{first}" and "{second}" in project "{project}"'))
def _(first: str, second: str, project: str) -> None:
    Project.create(project)
    for name in (first, second):
        _save_proving_network(name)


@given(parsers.parse('the proving workflow of milestone 1 is stored in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    form = build_workflow_form(build_raise_gas_workflow()._graph).model_dump(mode="json")
    answered = _client(lifecycle_context).post(
        f"/api/projects/{project}/workflows", json={"title": "Raise gas", "workflow": form}
    )
    assert answered.status_code == 201, answered.text


@when(parsers.parse('the workflow runs through the HTTP API on "{network}" to its end'))
def _(
    lifecycle_context: LifecycleContext,
    http_workflow_run_context: HttpWorkflowRunContext,
    network: str,
) -> None:
    run_id = _start(lifecycle_context, network)["id"]
    http_workflow_run_context.run_id = run_id
    ended = _wait_for_the_end(lifecycle_context, run_id)
    assert ended["status"] == "succeeded", ended
    http_workflow_run_context.answers["service"] = _read_answer(network)


@when(parsers.parse('the same workflow runs through the fluent API on "{network}" to its end'))
def _(http_workflow_run_context: HttpWorkflowRunContext, network: str) -> None:
    base = NetworkRef(project=_PROJECT, name=network)
    run = get_finished_run(
        build_raise_gas_workflow().run(project=_PROJECT, base=base), seconds=TIMEOUT_SECONDS
    )
    assert str(run.get_status()) == "succeeded", run.get_status()
    http_workflow_run_context.answers["notebook"] = _read_answer(network)


@when(parsers.parse('a step is added to the workflow while the run of "{network}" is live'))
def _(
    lifecycle_context: LifecycleContext,
    http_workflow_run_context: HttpWorkflowRunContext,
    network: str,
) -> None:
    started = _start(lifecycle_context, network)
    http_workflow_run_context.run_id = started["id"]
    http_workflow_run_context.version_of_the_run = started["workflow_version_id"]
    edited = _build_with_one_more_step()
    saved = _client(lifecycle_context).put(
        f"/api/projects/{_PROJECT}/workflows/{_WORKFLOW}",
        json={
            "title": "One more step",
            "workflow": build_workflow_form(edited._graph).model_dump(mode="json"),
        },
        headers={"If-Match": f'"{started["workflow_version_id"]}"'},
    )
    assert saved.status_code == 200, saved.text
    http_workflow_run_context.version_after_the_edit = saved.json()["version"]["version_id"]


def _build_with_one_more_step() -> Workflow:
    edited = build_raise_gas_workflow()
    edited.add_step(_ADDED_STEP, load, Var("base"))
    return edited


@then("the run in the service gives the answer the run from the notebook gives")
def _(http_workflow_run_context: HttpWorkflowRunContext) -> None:
    answers = http_workflow_run_context.answers
    assert answers["service"] == answers["notebook"], answers


@then(parsers.parse("the run in the service raised the gas to {gas_mw:g} MW"))
def _(http_workflow_run_context: HttpWorkflowRunContext, gas_mw: float) -> None:
    assert http_workflow_run_context.answers["service"]["gas_mw"] == gas_mw


@then("the edit made a new version of the workflow")
def _(http_workflow_run_context: HttpWorkflowRunContext) -> None:
    context = http_workflow_run_context
    assert context.version_after_the_edit != context.version_of_the_run


@then("the run finishes on the version it started with, and runs no step the edit added")
def _(
    lifecycle_context: LifecycleContext, http_workflow_run_context: HttpWorkflowRunContext
) -> None:
    context = http_workflow_run_context
    ended = _wait_for_the_end(lifecycle_context, context.run_id)
    assert ended["status"] == "succeeded", ended
    assert ended["workflow_version_id"] == context.version_of_the_run, ended
    steps = _client(lifecycle_context).get(
        f"/api/workflow-runs/{context.run_id}/steps", params={"limit": 200}
    )
    assert steps.status_code == 200, steps.text
    assert _ADDED_STEP not in {step["step_key"] for step in steps.json()["items"]}
