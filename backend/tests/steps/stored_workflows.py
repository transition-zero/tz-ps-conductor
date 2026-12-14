"""Shares ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus
from tz_ps_testing.workflow_runs import (
    TEN_YEARS_NAME,
    TEN_YEARS_TITLE,
    build_raise_gas_workflow,
    build_ten_years_workflow,
)
from tz_ps_workflow import Workflow

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor.dependencies import get_workflow_run_store


@dataclass
class StoredWorkflowContext:
    """``opened_version_id`` is the version a modeller read, so a later step can save from
    that same copy; ``current_version_id`` is the version the last write made, which the
    next write names as the one it read."""

    opened_version_id: str = ""
    current_version_id: str = ""
    first_version_id: str = ""
    run_id: str = ""


@pytest.fixture
def stored_workflow_context() -> StoredWorkflowContext:
    return StoredWorkflowContext()


def build_raise_gas(*, name: str = "raise-gas", with_a_note: bool = False) -> Workflow:
    """``with_a_note`` adds the variable the notebook's second save adds, so a scenario can
    store a workflow that differs from the first version by more than its title."""
    built = build_raise_gas_workflow(name)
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
    _build_workflow(name, with_a_note=with_a_note).write(written)
    return written.read_text(encoding="utf-8")


def _build_workflow(name: str, *, with_a_note: bool = False) -> Workflow:
    if name == TEN_YEARS_NAME:
        return build_ten_years_workflow()
    return build_raise_gas(name=name, with_a_note=with_a_note)


def build_stored_form(workflow: Workflow) -> dict[str, Any]:
    form: dict[str, Any] = build_workflow_form(workflow._graph).model_dump(mode="json")
    return form


def _workflows_url(project: str) -> str:
    return f"/api/projects/{project}/workflows"


def _create(context: LifecycleContext, project: str, name: str, title: str) -> None:
    assert name == "raise-gas", "the step module builds this one workflow"
    context.response = _client(context).post(
        _workflows_url(project), json={"title": title, "workflow": _build_form()}
    )


def save_the_ten_years_workflow(context: LifecycleContext, project: str) -> httpx2.Response:
    """The one POST of the ten-years form, which the ten-year run feature sends too."""
    return _client(context).post(
        _workflows_url(project),
        json={"title": TEN_YEARS_TITLE, "workflow": build_stored_form(build_ten_years_workflow())},
    )


@when(
    parsers.parse('the proving workflow of milestone 2 is saved as "{name}" in project "{project}"')
)
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    assert name == TEN_YEARS_NAME, "the step module builds this one workflow"
    lifecycle_context.response = save_the_ten_years_workflow(lifecycle_context, project)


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


_RUN_EXECUTOR = "stored-workflows"


@given(parsers.parse('a run of the stored "{name}" in project "{project}" has ended'))
def _(stored_workflow_context: StoredWorkflowContext, name: str, project: str) -> None:
    """Written to the store as the process that starts a run writes it, so the scenario
    solves nothing."""
    request = WorkflowRunRequest(
        project=project,
        workflow_name=name,
        workflow_version_id=stored_workflow_context.current_version_id,
        workflow_first_version_id=stored_workflow_context.current_version_id,
        code_hash="raise-gas",
        values={},
    )
    store = get_workflow_run_store()
    store.create("ended-run", request, executor_id=_RUN_EXECUTOR)
    store.record_outcome("ended-run", _RUN_EXECUTOR, WorkflowRunStatus.SUCCEEDED)
    stored_workflow_context.run_id = "ended-run"


@when(parsers.parse('"{name}" in project "{project}" is saved as "{to_name}"'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
    to_name: str,
) -> None:
    lifecycle_context.response = _client(lifecycle_context).put(
        f"{_workflows_url(project)}/{name}",
        json={
            "title": "Raise gas by 20 MW",
            "workflow": build_stored_form(build_raise_gas(name=to_name)),
        },
        headers={"If-Match": f'"{stored_workflow_context.current_version_id}"'},
    )


def _list_run_ids(lifecycle_context: LifecycleContext, project: str, name: str) -> list[str]:
    answered = _client(lifecycle_context).get(
        f"/api/projects/{project}/workflow-runs", params={"workflow": name}
    )
    assert answered.status_code == 200, answered.text
    return [run["id"] for run in answered.json()["items"]]


@then(parsers.parse('the workflow runs of "{name}" in project "{project}" hold that run'))
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    name: str,
    project: str,
) -> None:
    assert _list_run_ids(lifecycle_context, project, name) == [stored_workflow_context.run_id]


@then(parsers.parse('the workflow runs of "{name}" in project "{project}" hold none'))
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    assert _list_run_ids(lifecycle_context, project, name) == []


@then(
    parsers.parse(
        'the workflows of project "{project}" hold no "{old_name}", and "{name}" has that run '
        "as its latest"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    stored_workflow_context: StoredWorkflowContext,
    project: str,
    old_name: str,
    name: str,
) -> None:
    answered = _client(lifecycle_context).get(_workflows_url(project))
    assert answered.status_code == 200, answered.text
    by_name = {item["name"]: item for item in answered.json()["items"]}

    assert old_name not in by_name
    assert by_name[name]["latest_run"]["id"] == stored_workflow_context.run_id


@then(parsers.parse('that run reads as a run of "{name}"'))
def _(
    lifecycle_context: LifecycleContext, stored_workflow_context: StoredWorkflowContext, name: str
) -> None:
    answered = _client(lifecycle_context).get(
        f"/api/workflow-runs/{stored_workflow_context.run_id}"
    )
    assert answered.status_code == 200, answered.text
    assert answered.json()["name"] == name
