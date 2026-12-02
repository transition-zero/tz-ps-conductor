"""Shares ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_testing.workflow_runs import build_ten_years_workflow
from tz_ps_workflow import LoopBody, LoopInput, Output, Var, Workflow
from tz_ps_workflow._generator import build_stored_module_text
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


@dataclass
class StoredWorkflowContext:
    """``opened_version_id`` is the version a modeller read, so a later step can save from
    that same copy; ``current_version_id`` is the version the last write made, which the
    next write names as the one it read."""

    opened_version_id: str = ""
    current_version_id: str = ""
    first_version_id: str = ""


@pytest.fixture
def stored_workflow_context() -> StoredWorkflowContext:
    return StoredWorkflowContext()


def build_raise_gas(*, name: str = "raise-gas", with_a_note: bool = False) -> Workflow:
    """``with_a_note`` adds the variable the notebook's second save adds, so a scenario can
    store a workflow that differs from the first version by more than its title."""
    built = (
        Workflow(name)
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
    if with_a_note:
        built.add_variable("note", str, default="")
    return built


def _build_form(*, with_a_note: bool = False) -> dict[str, Any]:
    return build_workflow_form(build_raise_gas(with_a_note=with_a_note)._graph).model_dump(
        mode="json"
    )


def _write_text(name: str, tmp_path: Path, *, with_a_note: bool = False) -> str:
    """The generated header names the file, so the path is the one the server's own name
    for this workflow would give."""
    written = tmp_path / f"{name.replace('-', '_')}.py"
    build_raise_gas(name=name, with_a_note=with_a_note).write(written)
    return written.read_text(encoding="utf-8")


def _workflows_url(project: str) -> str:
    return f"/api/projects/{project}/workflows"


def _create(context: LifecycleContext, project: str, name: str, title: str) -> None:
    assert name == "raise-gas", "the step module builds this one workflow"
    context.response = _client(context).post(
        _workflows_url(project), json={"title": title, "workflow": _build_form()}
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
    parsers.parse(
        'the proving workflow of milestone 1 is saved as "{name}" in project "{project}" with '
        'the title "{title}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, project: str, title: str) -> None:
    _create(lifecycle_context, project, name, title)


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
    _create(lifecycle_context, project, name, "Raise gas by 20 MW")
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 201, lifecycle_context.response.text
    held = _body(lifecycle_context)["version"]["version_id"]
    stored_workflow_context.current_version_id = held
    stored_workflow_context.first_version_id = held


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


def _save_over(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
    *,
    with_a_note: bool,
) -> None:
    held = stored_workflow_context.current_version_id
    answered = _client(lifecycle_context).put(
        f"{_workflows_url(project)}/{name}",
        json={
            "title": "Someone else's edit",
            "workflow": _build_form(with_a_note=with_a_note),
        },
        headers={"If-Match": f'"{held}"'},
    )
    assert answered.status_code == 200, answered.text
    stored_workflow_context.current_version_id = answered.json()["version"]["version_id"]


@given(parsers.parse('another save of "{name}" in project "{project}" lands first'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    _save_over(lifecycle_context, stored_workflow_context, name, project, with_a_note=False)


@given(
    parsers.parse(
        'another save of "{name}" in project "{project}" lands first, holding another workflow'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    """The second version holds a workflow that differs from the first by a variable, not
    only by its title, so a restore of version 1 is told from version 2 by its code."""
    _save_over(lifecycle_context, stored_workflow_context, name, project, with_a_note=True)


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


@when(parsers.parse('"{name}" in project "{project}" is copied as "{to_name}"'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
    to_name: str,
) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{_workflows_url(project)}/{name}:copy",
        json={"name": to_name},
        headers={"If-Match": f'"{stored_workflow_context.current_version_id}"'},
    )


@then(parsers.parse('the stored code is the text the fluent API writes for "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str, tmp_path: Path) -> None:
    assert _body(lifecycle_context)["code"] == _write_text(name, tmp_path)


@then(parsers.parse("the stored version was restored from version {number:d}"))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    number: int,
) -> None:
    assert number == 1, "the scenarios restore the first version"

    assert (
        _body(lifecycle_context)["version"]["restored_from"]
        == stored_workflow_context.first_version_id
    )


@then(
    parsers.parse(
        'the stored version was copied from version {number:d} of "{name}" in project "{project}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    number: int,
    name: str,
    project: str,
) -> None:
    assert number == 1, "the scenarios copy the first version"

    assert _body(lifecycle_context)["version"]["copied_from"] == {
        "project": project,
        "workflow": name,
        "version_id": stored_workflow_context.first_version_id,
    }


@then(parsers.parse('a read of "{name}" in project "{project}" answers version number {number:d}'))
def _(lifecycle_context: LifecycleContext, name: str, project: str, number: int) -> None:
    """The write answers the version it wrote, so a plain read is what proves that version
    is the current one."""
    answered = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}")

    assert answered.status_code == 200, answered.text
    assert answered.json()["version"]["version_number"] == number


@then("the stored code is the text the fluent API writes for the ten-year workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    expected = build_stored_module_text(build_ten_years_workflow()._graph)

    assert _body(lifecycle_context)["code"] == expected


@then("the answered JSON form is the one the server writes for that workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["workflow"] == _build_form()


@then(parsers.parse('the stored title is "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    assert _body(lifecycle_context)["version"]["title"] == title


@then(parsers.parse("the stored version is number {number:d}"))
def _(lifecycle_context: LifecycleContext, number: int) -> None:
    assert _body(lifecycle_context)["version"]["version_number"] == number


@then(parsers.parse('"{name}" in project "{project}" has {count:d} versions'))
def _(lifecycle_context: LifecycleContext, name: str, project: str, count: int) -> None:
    answered = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}/versions")

    assert len(answered.json()["items"]) == count


@then(parsers.parse('"{name}" in project "{project}" has versions 1, 2 and 3'))
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    """The numbers, not the count: a history of 1, 3 and 3 holds three items too."""
    answered = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}/versions")

    assert [held["version_number"] for held in answered.json()["items"]] == [1, 2, 3]


@then(parsers.parse('the problem detail ends "{ending}"'))
def _(lifecycle_context: LifecycleContext, ending: str) -> None:
    assert _body(lifecycle_context)["detail"].endswith(ending)


@then(
    parsers.parse(
        'a read of version {number:d} of "{name}" in project "{project}" answers the text the '
        "fluent API writes with the note"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    number: int,
    name: str,
    project: str,
    tmp_path: Path,
) -> None:
    """Version numbers alone pass while a version's code is lost. Version 2 is the only one
    whose code differs, so it is the one that proves the history keeps the code."""
    held = _client(lifecycle_context).get(f"{_workflows_url(project)}/{name}/versions")
    assert held.status_code == 200, held.text
    version_id = next(
        entry["version_id"] for entry in held.json()["items"] if entry["version_number"] == number
    )

    answered = _client(lifecycle_context).get(
        f"{_workflows_url(project)}/{name}", params={"version": version_id}
    )

    assert answered.status_code == 200, answered.text
    assert answered.json()["code"] == _write_text(name, tmp_path, with_a_note=True)
