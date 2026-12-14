from __future__ import annotations

import copy
import json
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_http.app import build_app
from tz_ps_http.errors import UnconvertibleGraphError
from tz_ps_http.mcp import tool_support
from tz_ps_http.mcp.workflow_guide import _FUNCTION_AND_CALL
from tz_ps_http.workflow_forms import WorkflowForm
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_models import VersionId, WorkflowRunRequest
from tz_ps_testing.workflow_runs import RAISE_GAS_FORM, build_raise_gas_workflow
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_workflow_run_store

pytestmark = pytest.mark.usefixtures("registered_frameworks")

CallTool = Callable[..., CallToolResult]

_PROJECT = "Demo"
_NAME = "raise-gas"
_WORKFLOW = f"/api/projects/{_PROJECT}/workflows/{_NAME}"


def _store(name: str = _NAME) -> StoredWorkflow:
    return ProjectWorkflows.get(_PROJECT).add(build_raise_gas_workflow(name), title="First")


def _store_twice() -> tuple[str, str]:
    first = _store()
    built = build_raise_gas_workflow(_NAME)
    built.add_variable("note", str, default="")
    second = ProjectWorkflows.get(_PROJECT).save(
        built, title="Second", expected_version_id=VersionId(first.version.version_id)
    )
    return first.version.version_id, second.version.version_id


def _store_with_description(description: str) -> None:
    _describe_in_a_new_version(_store(), description)


def _describe_in_a_new_version(first: StoredWorkflow, description: str) -> None:
    ProjectWorkflows.get(_PROJECT).save(
        build_raise_gas_workflow(_NAME),
        title="First",
        description=description,
        expected_version_id=VersionId(first.version.version_id),
    )


def _store_with_function() -> None:
    form = WorkflowForm.model_validate(_FUNCTION_AND_CALL)
    ProjectWorkflows.get(_PROJECT).add(build_workflow(form), title="Functions")


def _read_text(result: CallToolResult) -> str:
    [content] = result.content
    assert isinstance(content, TextContent)
    return content.text


def _get(call_tool: CallTool, *, cap: int | None = None, **arguments: Any) -> CallToolResult:
    sent = {"project": _PROJECT, "workflow": _NAME, **arguments}
    if cap is None:
        return call_tool("get_workflow", sent)
    return call_tool("get_workflow", sent, max_response_bytes=cap)


@pytest.fixture(autouse=True)
def project() -> Project:
    return Project.create(_PROJECT)


def test_list_workflows_answers_each_stored_workflow_by_name_with_its_latest_run(
    call_tool: CallTool,
) -> None:
    # Arrange
    alpha = _store("alpha")
    zeta = _store("zeta")
    request = WorkflowRunRequest(
        project=_PROJECT,
        workflow_name="zeta",
        workflow_version_id=zeta.version.version_id,
        code_hash="zeta",
        values={},
    )
    get_workflow_run_store().create("zeta-run", request, executor_id="test")

    # Act
    page = call_tool("list_workflows", {"project": _PROJECT}).structured_content

    # Assert
    assert [listed["name"] for listed in page["workflows"]] == ["alpha", "zeta"]
    assert page["workflows"][0]["version_id"] == alpha.version.version_id
    assert page["workflows"][0]["version_number"] == 1
    assert page["workflows"][0]["latest_run"] is None
    assert page["workflows"][1]["latest_run"] == {"run_id": "zeta-run", "status": "queued"}
    assert (page["total"], page["next_offset"]) == (2, None)


def test_list_workflows_answers_a_renamed_workflow_with_the_run_of_its_old_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    first = _store("before")
    request = WorkflowRunRequest(
        project=_PROJECT,
        workflow_name="before",
        workflow_version_id=first.version.version_id,
        code_hash="before",
        values={},
    )
    get_workflow_run_store().create("before-run", request, executor_id="test")
    ProjectWorkflows.get(_PROJECT).rename(
        "before", to_name="after", expected_version_id=VersionId(first.version.version_id)
    )

    # Act
    page = call_tool("list_workflows", {"project": _PROJECT}).structured_content

    # Assert
    [listed] = page["workflows"]
    assert listed["name"] == "after"
    assert listed["latest_run"] == {"run_id": "before-run", "status": "queued"}


def test_list_workflows_leaves_out_a_workflow_that_only_a_run_names(call_tool: CallTool) -> None:
    # Arrange
    _store()
    request = WorkflowRunRequest(
        project=_PROJECT, workflow_name="from-a-notebook", code_hash="notebook", values={}
    )
    get_workflow_run_store().create("notebook-run", request, executor_id="test")

    # Act
    page = call_tool("list_workflows", {"project": _PROJECT}).structured_content

    # Assert
    assert [listed["name"] for listed in page["workflows"]] == [_NAME]


def test_list_workflows_refuses_a_project_that_does_not_exist(call_tool: CallTool) -> None:
    # Act
    result = call_tool("list_workflows", {"project": "Nowhere"})

    # Assert
    assert result.is_error
    assert "Nowhere" in _read_text(result)


def test_get_workflow_answers_the_form_the_route_answers_and_no_code(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    route = TestClient(build_app()).get(_WORKFLOW).json()

    # Act
    read = _get(call_tool).structured_content

    # Assert
    assert read["form"] == route["workflow"] == RAISE_GAS_FORM
    assert read["version_id"] == stored.version.version_id
    assert (read["version_number"], read["version_count"], read["title"]) == (1, 1, "First")
    assert read["unreadable_reason"] is None
    assert "code" not in read


def test_get_workflow_with_code_answers_the_stored_module(call_tool: CallTool) -> None:
    # Arrange
    _store()
    route = TestClient(build_app()).get(_WORKFLOW).json()

    # Act
    read = _get(call_tool, with_code=True).structured_content

    # Assert
    assert read["code"] == route["code"]


def test_get_workflow_reads_the_version_it_is_given(call_tool: CallTool) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    read = _get(call_tool, version_id=first).structured_content

    # Assert
    assert read["version_id"] == first != second
    assert read["form"] == RAISE_GAS_FORM
    assert read["version_count"] == 2


def test_get_workflow_refuses_a_workflow_that_does_not_exist(call_tool: CallTool) -> None:
    # Act
    result = call_tool("get_workflow", {"project": _PROJECT, "workflow": "absent"})

    # Assert
    assert result.is_error
    assert "absent" in _read_text(result)


def test_get_workflow_refuses_latest_as_a_version(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    result = _get(call_tool, version_id="@latest")

    # Assert
    assert result.is_error
    assert "version_id" in _read_text(result)


def test_get_workflow_answers_the_reason_a_stored_workflow_has_no_form(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("two packages announce the step 'workflow.load'")

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    read = _get(call_tool).structured_content

    # Assert
    assert read["form"] is None
    assert "announce" in read["unreadable_reason"]


def test_get_workflow_over_the_cap_drops_the_code_and_keeps_the_form(call_tool: CallTool) -> None:
    # Arrange
    _store()
    whole = _get(call_tool, with_code=True).structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    read = _get(call_tool, with_code=True, cap=cap).structured_content

    # Assert
    assert "code" not in read
    assert read["code_omitted"] is True
    assert read["form"] == RAISE_GAS_FORM


def test_get_workflow_answers_an_outline_when_the_form_alone_is_over_the_cap(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()
    whole = _get(call_tool).structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    read = _get(call_tool, cap=cap).structured_content

    # Assert
    assert "form" not in read
    assert read["form_omitted"] is True
    assert read["outline"] == [
        {"place": "steps.0", "kind": "step", "id": "load", "step": "workflow.load"},
        {"place": "steps.1", "kind": "step", "id": "check-gas", "step": "workflow.check"},
        {"place": "steps.2", "kind": "loop_until", "id": "raise-loop"},
        {"place": "steps.2.body.0", "kind": "step", "id": "solve", "step": "workflow.solve"},
        {"place": "steps.2.body.1", "kind": "finished_when"},
        {"place": "steps.2.body.2", "kind": "step", "id": "raise", "step": "workflow.change"},
        {"place": "steps.3", "kind": "step", "id": "save", "step": "workflow.save"},
    ]


def test_get_workflow_answers_the_nodes_it_names_whole(call_tool: CallTool) -> None:
    # Arrange
    _store()
    form: Any = copy.deepcopy(RAISE_GAS_FORM)

    # Act
    read = _get(call_tool, nodes=["raise-loop", "save"]).structured_content

    # Assert
    assert "form" not in read
    assert read["nodes"] == [
        {"place": "steps.2", "node": form["steps"][2]},
        {"place": "steps.3", "node": form["steps"][3]},
    ]


def test_get_workflow_refuses_a_node_the_workflow_does_not_hold(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    result = _get(call_tool, nodes=["nonesuch"])

    # Assert
    assert result.is_error
    assert "nonesuch" in _read_text(result)


def test_get_workflow_refuses_a_node_whose_entry_alone_is_over_the_cap(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()
    alone = _get(call_tool, nodes=["raise-loop"]).structured_content
    cap = tool_support.calculate_response_bytes(alone) - 1

    # Act
    result = _get(call_tool, nodes=["raise-loop"], cap=cap)

    # Assert
    assert result.is_error
    assert "'raise-loop'" in _read_text(result)
    assert str(cap) in _read_text(result)
    assert f"version_id '{alone['version_id']}'" in _read_text(result)


def test_get_workflow_names_fewer_nodes_when_the_nodes_together_are_over_the_cap(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()
    together = _get(call_tool, nodes=["load", "save"]).structured_content
    cap = tool_support.calculate_response_bytes(together) - 1

    # Act
    result = _get(call_tool, nodes=["load", "save"], cap=cap)

    # Assert
    assert result.is_error
    assert "fewer nodes" in _read_text(result)
    assert "components" not in _read_text(result)
    assert f"version_id '{together['version_id']}'" in _read_text(result)


def test_get_workflow_says_there_is_no_smaller_answer_when_the_outline_is_over_the_cap(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()
    whole = _get(call_tool).structured_content
    outline = _get(call_tool, cap=tool_support.calculate_response_bytes(whole) - 1)
    cap = tool_support.calculate_response_bytes(outline.structured_content) - 1

    # Act
    result = _get(call_tool, cap=cap)

    # Assert
    assert result.is_error
    assert "mcp.max_response_bytes" in _read_text(result)
    assert "components" not in _read_text(result)
    assert "by id" not in _read_text(result)


def test_the_outline_keeps_the_workflow_s_inputs_and_function_headers(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_with_function()
    whole = _get(call_tool, workflow="two-top-ups").structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    read = _get(call_tool, workflow="two-top-ups", cap=cap).structured_content

    # Assert
    assert read["form_omitted"] is True
    assert read["variables"] == whole["form"]["variables"]
    [function] = whole["form"]["functions"]
    assert read["functions"] == [
        {
            "name": "top-up",
            "parameters": function["parameters"],
            "result": function["result"],
        }
    ]
    assert "steps" not in read["functions"][0]


def test_get_workflow_answers_a_node_once_however_often_it_is_named(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    read = _get(call_tool, nodes=["save", "save"]).structured_content

    # Assert
    assert [placed["place"] for placed in read["nodes"]] == ["steps.3"]


def test_get_workflow_does_not_repeat_a_node_inside_a_node_it_names(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    read = _get(call_tool, nodes=["solve", "raise-loop"]).structured_content

    # Assert
    assert [placed["place"] for placed in read["nodes"]] == ["steps.2"]


def test_get_workflow_nodes_leave_out_a_description_that_would_fill_the_response(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_with_description("long " * 1000)

    # Act
    read = _get(call_tool, nodes=["load"], cap=2000).structured_content

    # Assert
    assert read["description_omitted"] is True
    assert "description" not in read
    assert read["nodes"][0]["node"]["id"] == "load"
    assert read["version_number"] == 2


def test_get_workflow_leaves_out_a_description_before_it_drops_the_form(
    call_tool: CallTool,
) -> None:
    # Arrange
    first = _store()
    cap = tool_support.calculate_response_bytes(_get(call_tool).structured_content) + 100
    _describe_in_a_new_version(first, "long " * 1000)

    # Act
    read = _get(call_tool, cap=cap).structured_content

    # Assert
    assert read["description_omitted"] is True
    assert "description" not in read
    assert read["form"] == RAISE_GAS_FORM


def test_get_workflow_leaves_out_a_title_too_when_the_description_alone_is_not_enough(
    call_tool: CallTool,
) -> None:
    # Arrange
    ProjectWorkflows.get(_PROJECT).add(build_raise_gas_workflow(_NAME), title="long " * 1000)

    # Act
    read = _get(call_tool, nodes=["load"], cap=2000).structured_content

    # Assert
    assert read["title_omitted"] is True
    assert "title" not in read
    assert read["nodes"][0]["node"]["id"] == "load"


def test_get_workflow_reads_a_node_inside_a_function(call_tool: CallTool) -> None:
    # Arrange
    _store_with_function()

    # Act
    read = _get(call_tool, workflow="two-top-ups", nodes=["top-up-change"]).structured_content

    # Assert
    [placed] = read["nodes"]
    assert placed["place"] == "functions.0.steps.0"
    assert placed["node"]["id"] == "top-up-change"


def test_get_workflow_refuses_nodes_of_a_form_that_does_not_read_back(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _store()

    def refuse(_graph: object) -> object:
        raise UnconvertibleGraphError("two packages announce the step 'workflow.load'")

    monkeypatch.setattr("tz_ps_http.workflow_reads.build_workflow_form", refuse)

    # Act
    result = _get(call_tool, nodes=["load"])

    # Assert
    assert result.is_error
    assert "announce" in _read_text(result)


def test_get_workflow_reads_the_whole_form_for_no_nodes(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    read = _get(call_tool, nodes=[]).structured_content

    # Assert
    assert read["form"] == RAISE_GAS_FORM
    assert "nodes" not in read


def test_the_version_id_description_says_to_leave_it_out_for_the_current_version(
    tools: dict[str, Tool],
) -> None:
    # Act
    description = tools["get_workflow"].input_schema["properties"]["version_id"]["description"]

    # Assert
    assert "Leave it out" in description


def test_list_workflows_pages_by_name(call_tool: CallTool) -> None:
    # Arrange
    for name in ("alpha", "beta", "gamma"):
        _store(name)

    # Act
    first = call_tool("list_workflows", {"project": _PROJECT, "limit": 2}).structured_content
    second = call_tool(
        "list_workflows", {"project": _PROJECT, "limit": 2, "offset": 2}
    ).structured_content

    # Assert
    assert [listed["name"] for listed in first["workflows"]] == ["alpha", "beta"]
    assert (first["total"], first["next_offset"]) == (3, 2)
    assert [listed["name"] for listed in second["workflows"]] == ["gamma"]
    assert (second["total"], second["next_offset"]) == (3, None)


def test_list_workflow_versions_answers_a_page_oldest_first(call_tool: CallTool) -> None:
    # Arrange
    first, second = _store_twice()

    # Act
    whole = call_tool(
        "list_workflow_versions", {"project": _PROJECT, "workflow": _NAME}
    ).structured_content
    page = call_tool(
        "list_workflow_versions", {"project": _PROJECT, "workflow": _NAME, "limit": 1}
    ).structured_content

    # Assert
    assert [version["version_id"] for version in whole["versions"]] == [first, second]
    assert [version["title"] for version in whole["versions"]] == ["First", "Second"]
    assert [version["version_id"] for version in page["versions"]] == [first]
    assert (page["total"], page["next_offset"]) == (2, 1)


def test_list_workflow_versions_refuses_a_workflow_that_does_not_exist(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool("list_workflow_versions", {"project": _PROJECT, "workflow": "absent"})

    # Assert
    assert result.is_error
    assert "absent" in _read_text(result)


def test_list_workflow_versions_leaves_out_a_description_that_would_fill_the_response(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_with_description("long " * 1000)

    # Act
    page = call_tool(
        "list_workflow_versions",
        {"project": _PROJECT, "workflow": _NAME, "limit": 1, "offset": 1},
        max_response_bytes=2000,
    ).structured_content

    # Assert
    [version] = page["versions"]
    assert version["description_omitted"] is True
    assert "description" not in version
    assert version["version_number"] == 2


def test_list_workflow_versions_keeps_the_description_of_a_version_that_fits(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_with_description("short")

    # Act
    page = call_tool(
        "list_workflow_versions", {"project": _PROJECT, "workflow": _NAME}
    ).structured_content

    # Assert
    assert [version["description"] for version in page["versions"]] == ["", "short"]
    assert all("description_omitted" not in version for version in page["versions"])


def test_list_workflow_versions_names_the_cap_to_raise_when_a_version_alone_is_over_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store()

    # Act
    result = call_tool(
        "list_workflow_versions",
        {"project": _PROJECT, "workflow": _NAME},
        max_response_bytes=50,
    )

    # Assert
    assert result.is_error
    assert "mcp.max_response_bytes" in _read_text(result)
    assert "components" not in _read_text(result)


def _build_refused_form() -> dict[str, Any]:
    form: Any = copy.deepcopy(RAISE_GAS_FORM)
    form["steps"][1]["keywords"]["no_such_parameter"] = 1
    return dict(form)


@pytest.mark.parametrize(
    "form", [RAISE_GAS_FORM, _build_refused_form()], ids=["accepted", "refused"]
)
def test_check_workflow_answers_what_the_check_route_answers(
    call_tool: CallTool, form: dict[str, Any]
) -> None:
    # Arrange
    route = TestClient(build_app()).post(
        f"/api/projects/{_PROJECT}/workflows:check", json={"workflow": form}
    )

    # Act
    checked = call_tool("check_workflow", {"project": _PROJECT, "form": form})

    # Assert
    assert route.status_code == 200, route.text
    assert not checked.is_error, _read_text(checked)
    assert checked.structured_content == route.json()
    assert (route.json()["refusal"] is None) is (form is RAISE_GAS_FORM)


def test_check_workflow_answers_the_compact_text_it_measured(call_tool: CallTool) -> None:
    # Act
    checked = call_tool("check_workflow", {"project": _PROJECT, "form": RAISE_GAS_FORM})

    # Assert
    assert _read_text(checked) == tool_support.serialize_response(checked.structured_content)


def test_check_workflow_over_the_cap_drops_the_code_and_keeps_the_rest(
    call_tool: CallTool,
) -> None:
    # Arrange
    whole = call_tool(
        "check_workflow", {"project": _PROJECT, "form": RAISE_GAS_FORM}
    ).structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    checked = call_tool(
        "check_workflow",
        {"project": _PROJECT, "form": RAISE_GAS_FORM},
        max_response_bytes=cap,
    ).structured_content

    # Assert
    assert "code" not in checked
    assert checked["code_omitted"] is True
    assert checked["refusal"] is None
    assert checked["functions"] == whole["functions"]


def test_check_workflow_names_the_cap_to_raise_when_nothing_smaller_fits(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool(
        "check_workflow",
        {"project": _PROJECT, "form": RAISE_GAS_FORM},
        max_response_bytes=10,
    )

    # Assert
    assert result.is_error
    assert "mcp.max_response_bytes" in _read_text(result)


def test_check_workflow_names_the_cap_to_raise_when_a_refusal_is_over_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    form = _build_refused_form()
    whole = call_tool("check_workflow", {"project": _PROJECT, "form": form}).structured_content
    assert whole["code"] is None

    # Act
    result = call_tool(
        "check_workflow",
        {"project": _PROJECT, "form": form},
        max_response_bytes=tool_support.calculate_response_bytes(whole) - 1,
    )

    # Assert
    assert result.is_error
    assert "mcp.max_response_bytes" in _read_text(result)
    assert "without its code" not in _read_text(result)


def test_check_workflow_publishes_the_shape_of_a_refusal_and_a_function(
    tools: dict[str, Tool],
) -> None:
    # Act
    schema = json.dumps(tools["check_workflow"].output_schema)

    # Assert
    for field in ("step_id", "parameter", "location", "is_required", "is_keyword_only"):
        assert f'"{field}"' in schema


def test_check_workflow_writes_nothing(call_tool: CallTool) -> None:
    # Act
    call_tool("check_workflow", {"project": _PROJECT, "form": RAISE_GAS_FORM})

    # Assert
    assert list(ProjectWorkflows.get(_PROJECT).list()) == []


def test_check_workflow_refuses_a_project_that_does_not_exist(call_tool: CallTool) -> None:
    # Act
    result = call_tool("check_workflow", {"project": "Nowhere", "form": RAISE_GAS_FORM})

    # Assert
    assert result.is_error
    assert "Nowhere" in _read_text(result)


@pytest.mark.parametrize(
    "name", ["list_workflows", "get_workflow", "list_workflow_versions", "check_workflow"]
)
def test_a_workflow_read_is_read_only_and_publishes_its_output_shape(
    tools: dict[str, Tool], name: str
) -> None:
    # Act
    tool = tools[name]

    # Assert
    assert tool.annotations is not None
    assert tool.annotations.read_only_hint is True
    assert tool.output_schema is not None
