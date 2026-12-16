from __future__ import annotations

import copy
import re
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_http.app import build_app
from tz_ps_http.errors import UnconvertibleGraphError
from tz_ps_http.mcp import tool_support
from tz_ps_models import VersionId
from tz_ps_testing import workflow_steps
from tz_ps_testing.workflow_runs import RAISE_GAS_FORM, build_raise_gas_workflow
from tz_ps_testing.workflow_steps import Fuel
from tz_ps_workflow import Output, ProjectWorkflows, StoredWorkflow, Var, Workflow

from tz_ps_conductor import Project

pytestmark = pytest.mark.usefixtures("registered_frameworks")

CallTool = Callable[..., CallToolResult]

_PROJECT = "Demo"
_NAME = "raise-gas"
_WORKFLOWS = f"/api/projects/{_PROJECT}/workflows"


@pytest.fixture(autouse=True)
def project() -> Project:
    return Project.create(_PROJECT)


def _workflows() -> ProjectWorkflows:
    return ProjectWorkflows.get(_PROJECT)


def _store(name: str = _NAME) -> StoredWorkflow:
    return _workflows().add(build_raise_gas_workflow(name), title="First")


def _store_twice() -> tuple[str, str]:
    first = _store()
    built = build_raise_gas_workflow(_NAME)
    built.add_variable("note", str, default="")
    second = _workflows().save(
        built, title="Second", expected_version_id=VersionId(first.version.version_id)
    )
    return first.version.version_id, second.version.version_id


def _read_text(result: CallToolResult) -> str:
    [content] = result.content
    assert isinstance(content, TextContent)
    return content.text


def _read_refusal(result: CallToolResult) -> str:
    """The SDK puts ``Error executing tool <name>: `` before a tool error's message."""
    assert result.is_error
    return re.sub(r"^Error executing tool \w+: ", "", _read_text(result))


def _count_versions(name: str = _NAME) -> int:
    return len(_workflows().list_versions(name))


def _build_refused_form() -> dict[str, Any]:
    form: Any = copy.deepcopy(RAISE_GAS_FORM)
    form["steps"][1]["keywords"]["no_such_parameter"] = 1
    return dict(form)


def _build_renamed_form(name: str) -> dict[str, Any]:
    return {**RAISE_GAS_FORM, "name": name}


def _save(call_tool: CallTool, expected: str, **arguments: Any) -> CallToolResult:
    sent = {
        "project": _PROJECT,
        "workflow": _NAME,
        "expected_version_id": expected,
        "form": RAISE_GAS_FORM,
        **arguments,
    }
    return call_tool("save_workflow", sent)


def test_create_workflow_stores_the_first_version_and_answers_its_form(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool("create_workflow", {"project": _PROJECT, "form": RAISE_GAS_FORM})

    # Assert
    assert not result.is_error, _read_text(result)
    created = result.structured_content
    [stored] = _workflows().list()
    assert created["version_id"] == stored.version.version_id
    assert (created["name"], created["version_number"], created["version_count"]) == (_NAME, 1, 1)
    assert created["title"] == stored.version.title == "create"
    assert created["form"] == RAISE_GAS_FORM


def test_create_workflow_refuses_a_name_the_project_holds(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    result = call_tool("create_workflow", {"project": _PROJECT, "form": RAISE_GAS_FORM})

    # Assert
    assert result.is_error
    assert "already exists" in _read_text(result)
    assert _count_versions() == 1


def test_create_workflow_refuses_a_form_the_check_refuses_naming_the_step_and_parameter(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool("create_workflow", {"project": _PROJECT, "form": _build_refused_form()})

    # Assert
    text = _read_refusal(result)
    assert text.startswith(
        "the workflow would be refused at step 'check-gas', parameter 'no_such_parameter': "
    )
    assert text.endswith("; nothing was saved")
    assert list(_workflows().list()) == []


def test_save_workflow_stores_a_version_on_top_of_the_one_it_read(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    changed: Any = copy.deepcopy(RAISE_GAS_FORM)
    changed["variables"][1]["default"] = 30.0

    # Act
    result = _save(call_tool, stored.version.version_id, form=changed)

    # Assert
    assert not result.is_error, _read_text(result)
    saved = result.structured_content
    current = _workflows().get_record(_NAME).version
    assert saved["version_id"] == current.version_id != stored.version.version_id
    assert (saved["version_number"], saved["version_count"], saved["title"]) == (2, 2, "save")
    assert saved["form"] == changed


def test_save_workflow_of_the_form_it_read_still_stores_a_version(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _save(call_tool, stored.version.version_id)

    # Assert
    assert not result.is_error, _read_text(result)
    assert _count_versions() == 2


def test_save_workflow_refuses_a_stale_version_naming_the_current_one(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = _save(call_tool, first)

    # Assert
    assert _read_refusal(result) == (
        f"workflow {_NAME!r} is at version {second}, not {first}; read it with get_workflow, "
        f"then send expected_version_id {second}"
    )
    assert _count_versions() == 2


def test_save_workflow_refuses_a_stale_version_before_it_checks_the_form(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = _save(call_tool, first, form=_build_refused_form())

    # Assert
    assert f"is at version {second}, not {first}" in _read_refusal(result)


@pytest.mark.parametrize(
    ("tool", "arguments", "method"),
    [
        ("save_workflow", {"form": RAISE_GAS_FORM}, "save"),
        ("rename_workflow", {"to_name": "raise-gas-2"}, "save"),
        ("restore_workflow_version", {"version_id": "first"}, "restore_version"),
        ("edit_workflow", {"operations": [{"op": "remove_node", "id": "check-gas"}]}, "save"),
    ],
)
def test_a_workflow_write_refuses_a_write_that_lands_after_its_own_check(
    call_tool: CallTool,
    monkeypatch: pytest.MonkeyPatch,
    tool: str,
    arguments: dict[str, Any],
    method: str,
) -> None:
    # Arrange
    first, second = _store_twice()
    saved_by_the_library = ProjectWorkflows.save
    written_by_the_library = getattr(ProjectWorkflows, method)
    meanwhile: list[str] = []

    def save_another_first(self: ProjectWorkflows, *args: Any, **kwargs: Any) -> object:
        if not meanwhile:
            other = saved_by_the_library(
                self,
                build_raise_gas_workflow(_NAME),
                title="in the editor",
                expected_version_id=VersionId(second),
            )
            meanwhile.append(other.version.version_id)
        return written_by_the_library(self, *args, **kwargs)

    monkeypatch.setattr(ProjectWorkflows, method, save_another_first)
    sent = {key: first if value == "first" else value for key, value in arguments.items()}

    # Act
    result = call_tool(
        tool, {"project": _PROJECT, "workflow": _NAME, "expected_version_id": second, **sent}
    )

    # Assert
    [other] = meanwhile
    assert f"is at version {other}, not {second}" in _read_refusal(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]
    assert _count_versions() == 3


def test_save_workflow_refuses_a_form_that_names_another_workflow(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _save(call_tool, stored.version.version_id, form=_build_renamed_form("raise-gas-2"))

    # Assert
    assert result.is_error
    assert "rename_workflow" in _read_text(result)
    assert _count_versions() == 1


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("save_workflow", {"workflow": _NAME, "form": RAISE_GAS_FORM}),
        ("rename_workflow", {"workflow": _NAME, "to_name": "raise-gas-2"}),
        ("restore_workflow_version", {"workflow": _NAME, "version_id": "v1"}),
        ("copy_workflow", {"workflow": _NAME, "to_name": "raise-gas-2"}),
        (
            "edit_workflow",
            {"workflow": _NAME, "operations": [{"op": "remove_node", "id": "check-gas"}]},
        ),
    ],
)
def test_a_workflow_write_refuses_latest_as_the_version_it_read(
    call_tool: CallTool, tool: str, arguments: dict[str, Any]
) -> None:
    # Arrange
    _store()

    # Act
    result = call_tool(tool, {"project": _PROJECT, "expected_version_id": "@latest", **arguments})

    # Assert
    text = _read_refusal(result)
    assert "expected_version_id" in text
    assert "should match pattern" in text
    assert _count_versions() == 1


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("restore_workflow_version", {"workflow": _NAME}),
        ("copy_workflow", {"workflow": _NAME, "to_name": "raise-gas-2"}),
    ],
)
def test_a_workflow_write_refuses_latest_as_the_version_it_takes(
    call_tool: CallTool, tool: str, arguments: dict[str, Any]
) -> None:
    # Arrange
    stored = _store()

    # Act
    result = call_tool(
        tool,
        {
            "project": _PROJECT,
            "version_id": "@latest",
            "expected_version_id": stored.version.version_id,
            **arguments,
        },
    )

    # Assert
    assert "should match pattern" in _read_refusal(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def test_rename_workflow_moves_the_history_and_writes_a_version_under_the_new_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()

    # Act
    result = call_tool(
        "rename_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": stored.version.version_id,
            "to_name": "raise-gas-2",
        },
    )

    # Assert
    assert not result.is_error, _read_text(result)
    renamed = result.structured_content
    assert [record.key.name for record in _workflows().list()] == ["raise-gas-2"]
    assert (renamed["name"], renamed["version_number"], renamed["version_count"]) == (
        "raise-gas-2",
        2,
        2,
    )
    assert renamed["title"] == "rename to raise-gas-2"
    assert renamed["form"] == _build_renamed_form("raise-gas-2")


def test_rename_workflow_refuses_a_stale_version(call_tool: CallTool) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "rename_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": first,
            "to_name": "raise-gas-2",
        },
    )

    # Assert
    assert result.is_error
    assert f"is at version {second}, not {first}" in _read_text(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def test_rename_workflow_refuses_a_workflow_whose_code_does_not_read_back(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("two packages announce the step 'workflow.load'")

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    result = call_tool(
        "rename_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": stored.version.version_id,
            "to_name": "raise-gas-2",
        },
    )

    # Assert
    assert result.is_error
    assert "two packages announce" in _read_text(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def _rename(call_tool: CallTool, expected: str, to_name: str = "raise-gas-2") -> CallToolResult:
    return call_tool(
        "rename_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": expected,
            "to_name": to_name,
        },
    )


def test_rename_workflow_keeps_an_argument_the_form_would_write_as_another_value(
    call_tool: CallTool,
) -> None:
    # Arrange
    built = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", workflow_steps.load, Var("base"))
        .add_step("describe", workflow_steps.set_description, Output("load"), Fuel.GAS)
    )
    stored = _workflows().add(built, title="First")

    # Act
    result = _rename(call_tool, stored.version.version_id)

    # Assert
    assert not result.is_error, _read_text(result)
    assert "description=Fuel.GAS" in _workflows().read_code("raise-gas-2")


def test_rename_workflow_refuses_its_own_name_before_it_reads_the_form(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("two packages announce the step 'workflow.load'")

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    result = _rename(call_tool, stored.version.version_id, to_name=_NAME)

    # Assert
    assert _read_refusal(result) == f"the workflow is already named {_NAME!r}"
    assert _count_versions() == 1


def test_rename_workflow_onto_a_taken_name_answers_a_head_that_moved_since_its_check(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    _store("raise-gas-2")
    saved_by_the_library = ProjectWorkflows.save
    meanwhile: list[str] = []

    def save_another_first(self: ProjectWorkflows, *args: Any, **kwargs: Any) -> StoredWorkflow:
        if not meanwhile:
            other = saved_by_the_library(
                self,
                build_raise_gas_workflow(_NAME),
                title="in the editor",
                expected_version_id=VersionId(stored.version.version_id),
            )
            meanwhile.append(other.version.version_id)
        return saved_by_the_library(self, *args, **kwargs)

    monkeypatch.setattr(ProjectWorkflows, "save", save_another_first)

    # Act
    result = _rename(call_tool, stored.version.version_id)

    # Assert
    [other] = meanwhile
    assert f"is at version {other}, not {stored.version.version_id}" in _read_refusal(result)
    assert _count_versions() == 2


def test_copy_workflow_of_the_current_version_stores_a_new_workflow(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = call_tool(
        "copy_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "to_name": "raise-gas-2",
            "expected_version_id": stored.version.version_id,
        },
    )

    # Assert
    assert not result.is_error, _read_text(result)
    copied = result.structured_content
    record = _workflows().get_record("raise-gas-2")
    assert copied["version_id"] == record.version.version_id
    assert (copied["name"], copied["version_number"], copied["version_count"]) == (
        "raise-gas-2",
        1,
        1,
    )
    assert record.version.copied_from is not None
    assert record.version.copied_from.version_id == stored.version.version_id
    assert copied["form"] == _build_renamed_form("raise-gas-2")


def test_copy_workflow_of_the_current_version_refuses_a_head_that_moved_on(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "copy_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "to_name": "raise-gas-2",
            "expected_version_id": first,
        },
    )

    # Assert
    assert result.is_error
    assert f"is at version {second}, not {first}" in _read_text(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def test_copy_workflow_of_the_current_version_requires_the_version_it_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()

    # Act
    result = call_tool(
        "copy_workflow", {"project": _PROJECT, "workflow": _NAME, "to_name": "raise-gas-2"}
    )

    # Assert
    assert _read_refusal(result) == (
        "copy_workflow of the current version requires expected_version_id (the version_id "
        "you last read); leave version_id unset to copy the current version"
    )
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def test_copy_workflow_of_a_named_version_refuses_another_version_it_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "copy_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "to_name": "raise-gas-2",
            "version_id": first,
            "expected_version_id": second,
        },
    )

    # Assert
    text = _read_refusal(result)
    assert "with version_id, leave expected_version_id out or send the same id" in text
    assert "If-Match" not in text
    assert [record.key.name for record in _workflows().list()] == [_NAME]


def test_copy_workflow_of_a_named_version_needs_no_guard(call_tool: CallTool) -> None:
    # Arrange
    first, _second = _store_twice()

    # Act
    result = call_tool(
        "copy_workflow",
        {"project": _PROJECT, "workflow": _NAME, "to_name": "raise-gas-2", "version_id": first},
    )

    # Assert
    assert not result.is_error, _read_text(result)
    copied_from = _workflows().get_record("raise-gas-2").version.copied_from
    assert copied_from is not None
    assert copied_from.version_id == first


def test_restore_workflow_version_stores_the_earlier_code_on_top(call_tool: CallTool) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "restore_workflow_version",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": first,
            "expected_version_id": second,
        },
    )

    # Assert
    assert not result.is_error, _read_text(result)
    restored = result.structured_content
    current = _workflows().get_record(_NAME).version
    assert restored["version_id"] == current.version_id
    assert current.restored_from == first
    assert (restored["version_number"], restored["version_count"]) == (3, 3)
    assert restored["form_omitted"] is True
    assert "form" not in restored


def test_restore_workflow_version_refuses_the_current_version(call_tool: CallTool) -> None:
    # Arrange
    _first, second = _store_twice()

    # Act
    result = call_tool(
        "restore_workflow_version",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": second,
            "expected_version_id": second,
        },
    )

    # Assert
    assert _read_refusal(result) == (
        f"version {second} is already the current version of {_NAME!r}; nothing to restore"
    )
    assert _count_versions() == 2


def test_restore_workflow_version_refuses_a_stale_version(call_tool: CallTool) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "restore_workflow_version",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": first,
            "expected_version_id": first,
        },
    )

    # Assert
    assert result.is_error
    assert f"is at version {second}, not {first}" in _read_text(result)
    assert _count_versions() == 2


def test_a_write_over_the_cap_omits_the_form_and_still_answers_the_version(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    whole = _save(call_tool, stored.version.version_id).structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    result = call_tool(
        "save_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": whole["version_id"],
            "form": RAISE_GAS_FORM,
        },
        max_response_bytes=cap,
    )

    # Assert
    assert not result.is_error, _read_text(result)
    saved = result.structured_content
    assert saved["form_omitted"] is True
    assert "form" not in saved
    assert saved["version_id"] == _workflows().get_record(_NAME).version.version_id
    assert saved["version_number"] == 3


def test_a_write_whose_form_does_not_convert_answers_the_reason_and_the_version(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("two packages announce the step 'workflow.load'")

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    result = _save(call_tool, stored.version.version_id)

    # Assert
    assert not result.is_error, _read_text(result)
    saved = result.structured_content
    assert saved["form_omitted"] is True
    assert "two packages announce" in saved["form_reason"]
    assert saved["version_number"] == 2


def test_a_refusal_of_a_write_starts_with_the_route_s_detail_and_names_what_to_act_on(
    call_tool: CallTool,
) -> None:
    # Arrange
    version_id = _store().version.version_id
    _store("raise-gas-2")
    route = TestClient(build_app()).put(
        f"{_WORKFLOWS}/{_NAME}",
        json={"title": "rename", "workflow": _build_renamed_form("raise-gas-2")},
        headers={"If-Match": f'"{version_id}"'},
    )

    # Act
    result = call_tool(
        "rename_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": version_id,
            "to_name": "raise-gas-2",
        },
    )

    # Assert
    assert route.status_code == 409, route.text
    assert _read_refusal(result).startswith(route.json()["detail"])
    assert "'raise-gas-2'" in _read_text(result)


@pytest.mark.parametrize(
    ("tool", "route_path", "body"),
    [
        (
            "create_workflow",
            _WORKFLOWS,
            {"title": "create", "workflow": RAISE_GAS_FORM},
        ),
        (
            "copy_workflow",
            f"{_WORKFLOWS}/raise-gas-2:copy",
            {"name": _NAME, "title": "copy"},
        ),
    ],
)
def test_a_refusal_of_a_taken_name_starts_with_the_route_s_detail(
    call_tool: CallTool, tool: str, route_path: str, body: dict[str, Any]
) -> None:
    # Arrange
    _store()
    other = _store("raise-gas-2")
    route = TestClient(build_app()).post(
        route_path, json=body, headers={"If-Match": f'"{other.version.version_id}"'}
    )
    arguments: dict[str, Any] = (
        {"form": RAISE_GAS_FORM}
        if tool == "create_workflow"
        else {
            "workflow": "raise-gas-2",
            "to_name": _NAME,
            "expected_version_id": other.version.version_id,
        }
    )

    # Act
    result = call_tool(tool, {"project": _PROJECT, **arguments})

    # Assert
    assert route.status_code == 409, route.text
    assert _read_refusal(result).startswith(route.json()["detail"])


def test_a_check_refusal_of_a_write_holds_what_the_route_s_refusal_places(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    route = TestClient(build_app()).put(
        f"{_WORKFLOWS}/{_NAME}",
        json={"title": "save", "workflow": _build_refused_form()},
        headers={"If-Match": f'"{stored.version.version_id}"'},
    )

    # Act
    result = _save(call_tool, stored.version.version_id, form=_build_refused_form())

    # Assert
    assert route.status_code == 422, route.text
    [placed] = route.json()["errors"]
    text = _read_text(result)
    assert result.is_error
    assert f"step {placed['step_id']!r}" in text
    assert f"parameter {placed['parameter']!r}" in text
    assert placed["message"] in text


@pytest.mark.parametrize(
    ("name", "destructive", "idempotent"),
    [
        ("create_workflow", False, False),
        ("copy_workflow", False, False),
        ("save_workflow", True, True),
        ("rename_workflow", True, True),
        ("restore_workflow_version", True, False),
        ("edit_workflow", True, False),
    ],
)
def test_a_workflow_write_is_annotated_as_what_it_changes(
    tools: dict[str, Tool], name: str, destructive: bool, idempotent: bool
) -> None:
    annotations = tools[name].annotations

    assert annotations is not None
    assert annotations.read_only_hint is False
    assert annotations.destructive_hint is destructive
    assert annotations.idempotent_hint is idempotent
    assert tools[name].output_schema is not None


def test_a_write_whose_title_is_over_the_cap_leaves_the_title_out_and_still_answers_the_version(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    long_title = "t" * 2_000

    # Act
    first = _save(call_tool, stored.version.version_id)
    capped = call_tool(
        "save_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": first.structured_content["version_id"],
            "form": RAISE_GAS_FORM,
            "title": long_title,
        },
        max_response_bytes=500,
    )

    # Assert
    assert not capped.is_error, _read_text(capped)
    saved = capped.structured_content
    assert saved["title_omitted"] is True
    assert "title" not in saved
    assert saved["form_omitted"] is True
    assert saved["version_id"] == _workflows().get_record(_NAME).version.version_id


def test_a_restore_whose_title_is_over_the_cap_leaves_the_title_out_and_still_answers_the_version(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    result = call_tool(
        "restore_workflow_version",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": first,
            "expected_version_id": second,
            "title": "t" * 2_000,
        },
        max_response_bytes=500,
    )

    # Assert
    assert not result.is_error, _read_text(result)
    restored = result.structured_content
    assert tool_support.calculate_response_bytes(restored) <= 500
    assert restored["title_omitted"] is True
    assert restored["version_id"] == _workflows().get_record(_NAME).version.version_id


def test_a_write_whose_form_reason_is_over_the_cap_still_answers_the_version_within_it(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("r" * 2_000)

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    result = call_tool(
        "save_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": stored.version.version_id,
            "form": RAISE_GAS_FORM,
        },
        max_response_bytes=500,
    )

    # Assert
    assert not result.is_error, _read_text(result)
    saved = result.structured_content
    assert tool_support.calculate_response_bytes(saved) <= 500
    assert saved["form_omitted"] is True
    assert saved["version_id"] == _workflows().get_record(_NAME).version.version_id


@pytest.mark.parametrize("to_name", ["Bad_Name", "new"])
def test_rename_workflow_places_a_refused_name_at_to_name(
    call_tool: CallTool, to_name: str
) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _rename(call_tool, stored.version.version_id, to_name=to_name)

    # Assert
    refusal = _read_refusal(result)
    assert "would be refused at to_name:" in refusal
    assert refusal.endswith("nothing was saved")
    assert [record.key.name for record in _workflows().list()] == [_NAME]
    assert _count_versions() == 1


def _store_with_a_lone_surrogate() -> StoredWorkflow:
    built = build_raise_gas_workflow(_NAME)
    built.add_variable("note", str, default="\ud800")
    return _workflows().add(built, title="First")


def test_a_copy_of_a_form_json_cannot_encode_answers_the_version_without_the_form(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store_with_a_lone_surrogate()

    # Act
    result = call_tool(
        "copy_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "to_name": "raise-gas-2",
            "expected_version_id": stored.version.version_id,
        },
    )

    # Assert
    assert not result.is_error, _read_text(result)
    copied = result.structured_content
    assert copied["version_id"] == _workflows().get_record("raise-gas-2").version.version_id
    assert copied["form_omitted"] is True
    assert "form" not in copied
    assert "\ud800" not in copied.get("form_reason", "")
    _read_text(result).encode()


def test_a_rename_of_a_form_json_cannot_encode_answers_the_version_without_the_form(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store_with_a_lone_surrogate()

    # Act
    result = _rename(call_tool, stored.version.version_id)

    # Assert
    assert not result.is_error, _read_text(result)
    renamed = result.structured_content
    assert renamed["version_id"] == _workflows().get_record("raise-gas-2").version.version_id
    assert renamed["form_omitted"] is True
    assert "form" not in renamed
    _read_text(result).encode()


def _measure_the_smallest_receipt(name: str) -> int:
    """A receipt with a version id longer than any adapter mints."""
    return tool_support.calculate_response_bytes(
        {"name": name, "version_id": "0" * 64, "facts_omitted": True, "form_omitted": True}
    )


def test_a_restore_whose_facts_are_over_the_cap_answers_the_name_and_the_version_id_within_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    first, second = _store_twice()
    cap = _measure_the_smallest_receipt(_NAME)

    # Act
    result = call_tool(
        "restore_workflow_version",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": first,
            "expected_version_id": second,
        },
        max_response_bytes=cap,
    )

    # Assert
    assert not result.is_error, _read_text(result)
    restored = result.structured_content
    assert len(_read_text(result).encode()) <= cap
    assert restored["facts_omitted"] is True
    assert restored["name"] == _NAME
    assert restored["version_id"] == _workflows().get_record(_NAME).version.version_id


@pytest.mark.parametrize(
    "tool",
    [
        "create_workflow",
        "save_workflow",
        "rename_workflow",
        "copy_workflow",
        "restore_workflow_version",
    ],
)
def test_a_write_refuses_before_it_stores_when_not_even_its_receipt_fits_the_cap(
    call_tool: CallTool, tool: str
) -> None:
    # Arrange
    first, second = _store_twice()
    answered_name = (
        _NAME if tool in {"save_workflow", "restore_workflow_version"} else "raise-gas-2"
    )
    cap = _measure_the_smallest_receipt(answered_name) - 1
    arguments_by_tool: dict[str, dict[str, Any]] = {
        "create_workflow": {"form": _build_renamed_form("raise-gas-2")},
        "save_workflow": {
            "workflow": _NAME,
            "expected_version_id": second,
            "form": {**RAISE_GAS_FORM, "name": _NAME},
        },
        "rename_workflow": {
            "workflow": _NAME,
            "expected_version_id": second,
            "to_name": "raise-gas-2",
        },
        "copy_workflow": {
            "workflow": _NAME,
            "expected_version_id": second,
            "to_name": "raise-gas-2",
        },
        "restore_workflow_version": {
            "workflow": _NAME,
            "version_id": first,
            "expected_version_id": second,
        },
    }

    # Act
    result = call_tool(
        tool, {"project": _PROJECT, **arguments_by_tool[tool]}, max_response_bytes=cap
    )

    # Assert
    assert result.is_error
    assert "nothing was saved" in _read_refusal(result)
    assert [record.key.name for record in _workflows().list()] == [_NAME]
    assert _count_versions() == 2
