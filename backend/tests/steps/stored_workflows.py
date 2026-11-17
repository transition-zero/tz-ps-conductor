"""The proving workflow of milestone 1, saved through the HTTP API.

The workflow is built here with the fluent API, exactly as the notebook builds it, so the
code the API answers can be compared with the text that same workflow writes. Shares
``lifecycle_context`` with api_lifecycle.py.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_testing.workflow_runs import build_ten_years_workflow
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

from tests.steps.api_lifecycle import LifecycleContext, _body, _client

_FILE_NAME = "raise_gas.py"

_TEN_YEARS_FILE_NAME = "ten_years.py"


@dataclass
class StoredWorkflowContext:
    """What a scenario opened, so a later step can save from that same copy."""

    opened_version_id: str = ""
    current_version_id: str = ""
    forms: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def stored_workflow_context() -> StoredWorkflowContext:
    return StoredWorkflowContext()


def build_raise_gas() -> Workflow:
    """The workflow of docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb."""
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    "Generator",
                    "gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_form() -> dict[str, Any]:
    return build_workflow_form(build_raise_gas()._graph).model_dump(mode="json")


def _workflows_url(project: str) -> str:
    return f"/api/projects/{project}/workflows"


def _create(context: LifecycleContext, project: str, name: str) -> None:
    del name
    context.response = _client(context).post(
        _workflows_url(project), json={"title": "Raise gas by 20 MW", "workflow": _build_form()}
    )


@when(
    parsers.parse('the proving workflow of milestone 2 is saved as "{name}" in project "{project}"')
)
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    del name
    lifecycle_context.response = _client(lifecycle_context).post(
        _workflows_url(project),
        json={
            "title": "Solve the data centre one year at a time",
            "workflow": build_workflow_form(build_ten_years_workflow()._graph).model_dump(
                mode="json"
            ),
        },
    )


@given(parsers.parse('project "{project}" exists'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    answered = _client(lifecycle_context).post("/api/projects", json={"name": project})
    assert answered.status_code == 201, answered.text


@when(
    parsers.parse('the proving workflow of milestone 1 is saved as "{name}" in project "{project}"')
)
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    _create(lifecycle_context, project, name)


@given(
    parsers.parse(
        'the proving workflow of milestone 1 is stored as "{name}" in project "{project}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    _create(lifecycle_context, project, name)
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 201, lifecycle_context.response.text
    stored_workflow_context.current_version_id = _body(lifecycle_context)["version"]["version_id"]


@given(parsers.parse('a modeller opens "{name}" in project "{project}"'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    answered = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}")
    assert answered.status_code == 200, answered.text
    stored_workflow_context.opened_version_id = answered.json()["version"]["version_id"]


@given(parsers.parse('another save of "{name}" in project "{project}" lands first'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    held = stored_workflow_context.current_version_id
    answered = _client(lifecycle_context).put(
        f"{_workflows_url(project)}/{name}",
        json={"title": "Someone else's edit", "workflow": _build_form()},
        headers={"If-Match": f'"{held}"'},
    )
    assert answered.status_code == 200, answered.text
    stored_workflow_context.current_version_id = answered.json()["version"]["version_id"]


@when(parsers.parse('the modeller saves "{name}" in project "{project}" from the copy they opened'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    lifecycle_context.response = _client(lifecycle_context).put(
        f"{_workflows_url(project)}/{name}",
        json={"title": "A late edit", "workflow": _build_form()},
        headers={"If-Match": f'"{stored_workflow_context.opened_version_id}"'},
    )


@when(parsers.parse('version 1 of "{name}" in project "{project}" is restored'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    versions = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}/versions").json()
    first = versions["items"][0]["version_id"]
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{_workflows_url(project)}/{name}/versions/{first}:restore",
        json={},
        headers={"If-Match": f'"{stored_workflow_context.current_version_id}"'},
    )


@when(parsers.parse('"{name}" in project "{project}" is read'))
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}")


@then("the stored code is the text the fluent API writes for that workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    expected = build_module_text(build_raise_gas()._graph, _FILE_NAME)

    assert _body(lifecycle_context)["code"] == expected


@then("the stored code is the text the fluent API writes for the ten-year workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    expected = build_module_text(build_ten_years_workflow()._graph, _TEN_YEARS_FILE_NAME)

    assert _body(lifecycle_context)["code"] == expected


@then("the answered JSON form is the one the server writes for that workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["workflow"] == _build_form()


@then(parsers.parse('the stored title is "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    """Version 2 saves the same code under another title, so the title is the only thing
    that tells a restore of version 1 from a restore of version 2."""
    assert _body(lifecycle_context)["version"]["title"] == title


@then(parsers.parse("the stored version is number {number:d}"))
def _(lifecycle_context: LifecycleContext, number: int) -> None:
    assert _body(lifecycle_context)["version"]["version_number"] == number


@then(parsers.parse('"{name}" in project "{project}" has {count:d} versions'))
def _(lifecycle_context: LifecycleContext, name: str, project: str, count: int) -> None:
    answered = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}/versions")

    assert len(answered.json()["items"]) == count


@then(parsers.parse('the problem is "{slug}" and its detail ends "{ending}"'))
def _(lifecycle_context: LifecycleContext, slug: str, ending: str) -> None:
    body = _body(lifecycle_context)

    assert body["type"].endswith(f"/{slug}")
    assert body["detail"].endswith(ending)


@when(parsers.parse('the proving workflow of milestone 1 is checked in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{_workflows_url(project)}:check", json={"workflow": _build_form()}
    )


@when(parsers.parse('a workflow whose loop takes no pass is checked in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    form = _build_form()
    loop = next(node for node in form["steps"] if node["kind"] == "loop_until")
    loop["max_passes"] = 0
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{_workflows_url(project)}:check", json={"workflow": form}
    )


@then("the checked code is the text the fluent API writes for that workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    expected = build_module_text(build_raise_gas()._graph, _FILE_NAME)

    assert _body(lifecycle_context)["code"] == expected


@then("the check answers no code")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["code"] is None


@then(
    parsers.parse(
        'the check places its refusal on the step "{step_id}" at the parameter "{parameter}"'
    )
)
def _(lifecycle_context: LifecycleContext, step_id: str, parameter: str) -> None:
    refusal = _body(lifecycle_context)["refusal"]

    assert (refusal["step_id"], refusal["parameter"]) == (step_id, parameter)


@then(parsers.parse('project "{project}" holds no workflow'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    """The stored list, not the list of workflows that runs name: a check that stored one
    would be in the first and in neither of the others."""
    listed = _client(lifecycle_context).get(f"/api/projects/{project}/stored-workflows")

    assert listed.json()["items"] == []


@when(parsers.parse('the stored workflows of project "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).get(
        f"/api/projects/{project}/stored-workflows"
    )


@then(parsers.parse('the stored list names "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert [item["name"] for item in _body(lifecycle_context)["items"]] == [name]


@when("the workflow variable types are listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = _client(lifecycle_context).get("/api/workflow-variable-types")


@then("no type names NetworkRef")
def _(lifecycle_context: LifecycleContext) -> None:
    assert "NetworkRef" not in [item["label"] for item in _body(lifecycle_context)["items"]]


@then(parsers.parse('the type of a saved network is labelled "{label}"'))
def _(lifecycle_context: LifecycleContext, label: str) -> None:
    held = {item["name"]: item["label"] for item in _body(lifecycle_context)["items"]}

    assert held["NetworkRef"] == label
