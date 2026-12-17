from __future__ import annotations

import importlib
import json
import re
from collections.abc import Callable
from typing import Any, cast

import pytest
from mcp.types import CallToolResult, TextContent
from pydantic import JsonValue
from tz_ps_testing.fixtures import InstallStepPackage
from tz_ps_testing.workflow_runs import WIND_MW, build_raise_gas_workflow
from tz_ps_testing.workflow_steps import (
    Fuel,
    Stage,
    get_stage,
    list_stages,
    read_objective,
    remove_components,
    set_carrier,
    set_component_values,
    set_marginal_cost,
)
from tz_ps_workflow import (
    Branch,
    FunctionBody,
    LoopBody,
    LoopInput,
    Output,
    PassNumber,
    Previous,
    ProjectWorkflows,
    StoredWorkflow,
    Var,
    Workflow,
)
from tz_ps_workflow.graph import Comparison, ConditionStep, LoopStep, iterate_graph_steps
from tz_ps_workflow.steps import Add, OnInfeasible, calculate, list_years, load, save, solve

from tz_ps_conductor import Network, Project

pytestmark = pytest.mark.usefixtures("registered_frameworks")

CallTool = Callable[..., CallToolResult]

_PROJECT = "Demo"
_NAME = "raise-gas"


@pytest.fixture(autouse=True)
def project() -> Project:
    return Project.create(_PROJECT)


def _build_costs() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_branches(*, with_otherwise: bool) -> Workflow:
    then = Branch().add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
    otherwise = Branch()
    if with_otherwise:
        otherwise.add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_years() -> Workflow:
    body = LoopBody().add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years)
        .add_for_each("years", items=Output("years-of-base"), body=body, start=Output("load"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_top_ups() -> Workflow:
    top_up = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=Var("cost"))
        .set_result(Output("raise-coal"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", top_up)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up")
        .add_call("second", "top-up", cost=25.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _store(workflow: Workflow) -> StoredWorkflow:
    return ProjectWorkflows.get(_PROJECT).add(workflow, title="First")


def _edit(call_tool: CallTool, stored: StoredWorkflow, *operations: dict[str, Any]) -> Any:
    sent = {
        "project": _PROJECT,
        "workflow": _NAME,
        "expected_version_id": stored.version.version_id,
        "operations": list(operations),
    }
    return call_tool("edit_workflow", sent)


def _read_answer(result: CallToolResult) -> dict[str, Any]:
    assert not result.is_error, _read_text(result)
    answer: dict[str, Any] = result.structured_content or {}
    return answer


def _read_text(result: CallToolResult) -> str:
    [content] = result.content
    assert isinstance(content, TextContent)
    return content.text


def _read_refusal(result: CallToolResult) -> str:
    """Asserts too that the refused edit saved nothing."""
    assert result.is_error, result.structured_content
    assert len(ProjectWorkflows.get(_PROJECT).list_versions(_NAME)) == 1
    return re.sub(r"^Error executing tool \w+: ", "", _read_text(result))


def _build_cost_node(**fields: Any) -> dict[str, Any]:
    return {
        "kind": "step",
        "step": "testing.set_marginal_cost",
        "keywords": {"generator": "wind", "cost_per_mwh": 5},
        **fields,
    }


def _build_read(step_id: str, *attributes: str) -> dict[str, Any]:
    return {"$output": step_id, "attributes": list(attributes)}


def _list_ids(nodes: list[dict[str, Any]]) -> list[str]:
    return [node["id"] for node in nodes if "id" in node]


def _get_node(nodes: list[dict[str, Any]], node_id: str) -> dict[str, Any]:
    return next(node for node in nodes if node.get("id") == node_id)


def test_a_node_added_into_a_chain_joins_it_and_reports_the_read_that_changed(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": _build_cost_node(), "position": {"after": "raise-gas"}},
        )
    )

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps) == ["load", "raise-gas", "set-marginal-cost", "raise-coal", "save"]
    assert "input" not in _get_node(steps, "raise-coal")
    assert answer["ids"] == ["set-marginal-cost"]
    assert answer["rewired"] == [
        {
            "node": "raise-coal",
            "read": "input",
            "was": _build_read("raise-gas"),
            "now": _build_read("set-marginal-cost"),
        }
    ]
    assert answer["pinned"] == []
    assert (answer["version_number"], answer["title"]) == (2, "add 1 node")


def test_readers_keep_pins_the_node_below_and_reports_the_pin(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                "op": "add_node",
                "node": _build_cost_node(id="aside"),
                "position": {"before": "raise-coal"},
                "readers": "keep",
            },
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "raise-coal")["input"] == _build_read("raise-gas")
    assert answer["rewired"] == []
    assert answer["pinned"] == [
        {"node": "raise-coal", "read": "input", "to": _build_read("raise-gas")}
    ]


def test_readers_keep_above_a_loop_until_is_refused_with_the_remedy(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(
        call_tool,
        stored,
        {
            "op": "add_node",
            "node": _build_cost_node(id="scale"),
            "position": {"before": "raise-loop"},
            "readers": "keep",
        },
    )

    # Assert
    assert _read_refusal(result) == (
        "the loop until 'raise-loop' starts from what flows into it, and has no input to keep "
        "it reading 'check-gas'; send readers \"follow\" to let it start from 'scale', or put "
        "the new node below the loop; nothing was saved"
    )


def test_readers_keep_above_an_if_pins_the_first_node_of_each_branch(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    node = _build_cost_node(id="scale")

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": node, "position": {"before": "pick"}, "readers": "keep"},
        )
    )

    # Assert
    pick = _get_node(answer["form"]["steps"], "pick")
    assert pick["then"][0]["input"] == pick["otherwise"][0]["input"] == _build_read("load")
    assert [pin["node"] for pin in answer["pinned"]] == ["raise-gas", "raise-coal"]


def test_readers_keep_above_an_if_with_an_empty_branch_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=False))
    node = _build_cost_node(id="scale")

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "add_node", "node": node, "position": {"before": "pick"}, "readers": "keep"},
    )

    # Assert
    refusal = _read_refusal(result)
    assert "the If 'pick'" in refusal and "'otherwise'" in refusal
    assert 'send readers "follow"' in refusal


def test_a_node_added_at_the_start_of_a_branch_is_read_by_the_node_that_was_first(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    position = {"start": {"frame": "pick", "branch": "then"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": _build_cost_node(id="first"), "position": position},
        )
    )

    # Assert
    assert _list_ids(_get_node(answer["form"]["steps"], "pick")["then"]) == ["first", "raise-gas"]
    assert answer["rewired"] == [
        {
            "node": "raise-gas",
            "read": "input",
            "was": _build_read("load"),
            "now": _build_read("first"),
        }
    ]


def test_readers_keep_at_the_start_of_a_branch_pins_to_what_flows_into_the_if(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    position = {"start": {"frame": "pick", "branch": "then"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                "op": "add_node",
                "node": _build_cost_node(id="first"),
                "position": position,
                "readers": "keep",
            },
        )
    )

    # Assert
    assert answer["pinned"] == [{"node": "raise-gas", "read": "input", "to": _build_read("load")}]


def test_a_node_added_at_the_end_of_a_loop_body_becomes_what_each_pass_carries(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_years())
    position = {"end": {"frame": "years", "branch": "body"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": _build_cost_node(id="last"), "position": position},
        )
    )

    # Assert
    assert answer["rewired"] == [
        {
            "node": "years",
            "read": "carry",
            "was": _build_read("raise-gas"),
            "now": _build_read("last"),
        }
    ]


def test_readers_keep_at_the_end_of_a_loop_body_is_refused_naming_the_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    position = {"end": {"frame": "raise-loop", "branch": "body"}}

    # Act
    result = _edit(
        call_tool,
        stored,
        {
            "op": "add_node",
            "node": _build_cost_node(id="last"),
            "position": position,
            "readers": "keep",
        },
    )

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith("the loop until 'raise-loop' passes on")
    assert "keep it passing on 'raise'" in refusal


def test_a_removed_node_leaves_its_reader_what_it_read(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    answer = _read_answer(_edit(call_tool, stored, {"op": "remove_node", "id": "raise-gas"}))

    # Assert
    assert _list_ids(answer["form"]["steps"]) == ["load", "raise-coal", "save"]
    assert "input" not in _get_node(answer["form"]["steps"], "raise-coal")
    assert answer["rewired"] == [
        {
            "node": "raise-coal",
            "read": "input",
            "was": _build_read("raise-gas"),
            "now": _build_read("load"),
        }
    ]


def test_a_removed_node_that_named_its_input_leaves_its_reader_that_input_by_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("cut", set_marginal_cost, Output("load"), generator="gas", cost_per_mwh=1.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(_edit(call_tool, stored, {"op": "remove_node", "id": "cut"}))

    # Assert
    assert _get_node(answer["form"]["steps"], "save")["input"] == _build_read("load")
    assert answer["pinned"] == [{"node": "save", "read": "input", "to": _build_read("load")}]


def test_a_removed_node_that_another_reads_by_name_is_refused_unless_the_edit_updates_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    remove = {"op": "remove_node", "id": "check-gas"}
    read_by_name = {
        "op": "update_node",
        "id": "save",
        "set": {"input": _build_read("check-gas")},
    }
    read_the_loop = {"op": "update_node", "id": "save", "clear": [{"field": "input"}]}

    # Act
    refused = _edit(call_tool, stored, read_by_name, remove)

    # Assert
    refusal = _read_refusal(refused)
    assert refusal.startswith("the node 'save' reads 'check-gas' by name as its input")
    assert not _edit(call_tool, stored, read_by_name, remove, read_the_loop).is_error


def test_a_moved_node_leaves_one_chain_and_joins_another(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "move_node", "id": "raise-gas", "position": {"after": "raise-coal"}},
        )
    )

    # Assert
    assert _list_ids(answer["form"]["steps"]) == ["load", "raise-coal", "raise-gas", "save"]
    reads = {read["node"]: (read["was"], read["now"]) for read in answer["rewired"]}
    assert reads == {
        "raise-coal": (_build_read("raise-gas"), _build_read("load")),
        "raise-gas": (_build_read("load"), _build_read("raise-coal")),
        "save": (_build_read("raise-coal"), _build_read("raise-gas")),
    }


def test_a_node_moved_into_its_own_frame_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_years())

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "move_node", "id": "years", "position": {"after": "raise-gas"}},
    )

    # Assert
    assert "cannot move beside itself or into itself" in _read_refusal(result)


def test_an_edit_that_would_move_the_read_of_a_node_it_does_not_name_is_refused(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("raise", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("cut", set_marginal_cost, Output("load"), generator="gas", cost_per_mwh=1.0)
        .add_loop_until("raise-loop", max_passes=5, body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    result = _edit(call_tool, stored, {"op": "remove_node", "id": "cut"})

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'raise-loop' would read 'aside' as its start where it read 'cut', and no "
        "operation names it"
    )


def test_set_replaces_the_keywords_it_names_and_clear_takes_one_out(call_tool: CallTool) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step(
            "set-gas",
            set_component_values,
            component_type="Generator",
            name="gas",
            p_nom=1.0,
            carrier="gas",
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                "op": "update_node",
                "id": "set-gas",
                "set": {"keywords": {"p_nom": 2, "marginal_cost": 3.5}},
                "clear": [{"keyword": "carrier"}],
            },
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "set-gas")["keywords"] == {
        "component_type": "Generator",
        "name": "gas",
        "p_nom": 2.0,
        "marginal_cost": 3.5,
    }


def test_a_set_value_is_read_back_by_the_type_of_the_parameter_it_goes_to(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("drop", remove_components, Output("load"), "Generator", "gas")
        .add_step("set-fuel", set_carrier, generators=["gas"], carrier=Fuel.GAS)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "update_node", "id": "set-fuel", "set": {"keywords": {"carrier": "coal"}}},
        {"op": "update_node", "id": "drop", "set": {"keywords": {"names": ["gas", "oil"]}}},
    )

    # Assert
    _read_answer(result)
    expected = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("drop", remove_components, Output("load"), "Generator", "gas", "oil")
        .add_step("set-fuel", set_carrier, generators=["gas"], carrier=Fuel.COAL)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    workflows = ProjectWorkflows.get(_PROJECT)
    assert workflows.read_code(_NAME) == workflows.build_stored_code(expected)


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        pytest.param(
            {"id": "raise-loop", "clear": [{"field": "max_passes"}]},
            "the loop until 'raise-loop' requires its max_passes, so an edit cannot clear it",
            id="required",
        ),
        pytest.param(
            {"id": "raise-loop", "set": {"start": {"$output": "load"}}},
            "the loop until 'raise-loop' holds no start; it holds max_passes, on_limit",
            id="not-held",
        ),
        pytest.param(
            {"id": "check-gas", "clear": [{"keyword": "note.text"}]},
            "the step 'check-gas' gives no value to its keyword 'note.text'",
            id="not-given",
        ),
        pytest.param(
            {"id": "no-such-node", "new_id": "other"},
            "the workflow 'raise-gas' holds no node 'no-such-node'",
            id="no-node",
        ),
        pytest.param(
            {"id": "check-gas", "new_id": "save"},
            "the workflow would be refused at step 'save': the workflow 'raise-gas' already has "
            "a step 'save'",
            id="taken-id",
        ),
        pytest.param(
            {"id": "check-gas", "set": {"keywords": {"no_such_parameter": 1}}},
            "the workflow would be refused at step 'check-gas', parameter 'no_such_parameter': ",
            id="check",
        ),
    ],
)
def test_an_update_that_cannot_be_applied_is_refused_and_saves_nothing(
    call_tool: CallTool, operation: dict[str, Any], message: str
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    rename = {"op": "update_node", "id": "load", "new_id": "load-base"}

    # Act
    result = _edit(call_tool, stored, rename, {"op": "update_node", **operation})

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith(message)
    assert refusal.endswith("; nothing was saved")


def test_a_null_input_is_a_value_for_a_step_and_is_refused_for_a_call(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = _build_top_ups().add_step("objective", read_objective, 1.0, amount=2.0)
    stored = _store(workflow)

    # Act
    refused = _edit(call_tool, stored, {"op": "update_node", "id": "first", "set": {"input": None}})

    # Assert
    assert "reads a network" in _read_refusal(refused)
    answer = _read_answer(
        _edit(call_tool, stored, {"op": "update_node", "id": "objective", "set": {"input": None}})
    )
    assert _get_node(answer["form"]["steps"], "objective")["input"] is None


def test_a_renamed_node_is_renamed_in_each_read_of_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, {"op": "update_node", "id": "solve", "new_id": "try-solve"})
    )

    # Assert
    _, test, _ = _get_node(answer["form"]["steps"], "raise-loop")["body"]
    assert test["condition"] == _build_read("try-solve", "is_feasible")
    assert test["value"] == _build_read("try-solve", "network")
    assert answer["rewired"] == []


def test_a_copy_goes_after_its_original_and_reads_what_flows_into_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))

    # Act
    answer = _read_answer(_edit(call_tool, stored, {"op": "duplicate_node", "id": "pick"}))

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps) == ["load", "pick", "pick-2", "save"]
    copy = _get_node(steps, "pick-2")
    assert [_list_ids(copy[branch]) for branch in ("then", "otherwise")] == [
        ["raise-gas-2"],
        ["raise-coal-2"],
    ]
    assert copy["then"][0]["input"] == copy["otherwise"][0]["input"] == _build_read("load")
    assert answer["ids"] == ["pick-2"]
    assert [(read["node"], read["now"]) for read in answer["rewired"]] == [
        ("save", _build_read("pick-2"))
    ]


def test_a_call_is_added_and_updated_and_its_function_s_steps_are_edited_by_id(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    call = {"kind": "call", "function": "top-up", "arguments": {"cost": 5}}
    lower = _build_cost_node(
        id="raise-wind", keywords={"generator": "wind", "cost_per_mwh": {"$param": "cost"}}
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": call, "position": {"before": "save"}},
            {"op": "update_node", "id": "second", "set": {"input": _build_read("load")}},
            {"op": "update_node", "id": "second", "clear": [{"argument": "cost"}]},
            {"op": "add_node", "node": lower, "position": {"start": {"function": "top-up"}}},
        )
    )

    # Assert
    steps = answer["form"]["steps"]
    assert _get_node(steps, "top-up") == {"id": "top-up", **call, "arguments": {"cost": 5.0}}
    assert _get_node(steps, "second") == {
        "kind": "call",
        "id": "second",
        "function": "top-up",
        "input": _build_read("load"),
    }
    [function] = answer["form"]["functions"]
    assert _list_ids(function["steps"]) == ["raise-wind", "raise-gas", "raise-coal"]
    assert {
        "node": "raise-gas",
        "read": "input",
        "was": {"$param": "net"},
        "now": _build_read("raise-wind"),
    } in answer["rewired"]


def test_a_removed_node_that_a_function_gives_back_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())

    # Act
    result = _edit(call_tool, stored, {"op": "remove_node", "id": "raise-coal"})

    # Assert
    assert _read_refusal(result).startswith(
        "the function 'top-up' reads 'raise-coal' by name as its result"
    )


def test_an_id_the_edit_removed_is_not_given_to_a_new_node(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "remove_node", "id": "raise-gas"},
        {
            "op": "add_node",
            "node": _build_cost_node(id="raise-gas"),
            "position": {"after": "load"},
        },
    )

    # Assert
    assert "this edit removes a node 'raise-gas'" in _read_refusal(result)


def test_a_value_no_parameter_takes_names_the_node_the_agent_gave_no_id(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    node = _build_cost_node(keywords={"generator": "gas", "cost_per_mwh": "dear"})

    # Act
    result = _edit(
        call_tool, stored, {"op": "add_node", "node": node, "position": {"before": "save"}}
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the workflow would be refused at step 'set-marginal-cost', parameter 'cost_per_mwh': "
    )


def test_an_edit_of_a_version_the_workflow_has_left_names_the_current_one(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    saved = _read_answer(_edit(call_tool, stored, {"op": "remove_node", "id": "raise-gas"}))

    # Act
    result = _edit(call_tool, stored, {"op": "remove_node", "id": "raise-coal"})

    # Assert
    assert result.is_error
    assert (
        f"is at version {saved['version_id']}, not {stored.version.version_id}; read it with "
        "get_workflow"
    ) in _read_text(result)
    assert len(ProjectWorkflows.get(_PROJECT).list_versions(_NAME)) == 2


def test_an_edit_whose_form_is_over_the_cap_still_answers_what_it_did(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    result = call_tool(
        "edit_workflow",
        {
            "project": _PROJECT,
            "workflow": _NAME,
            "expected_version_id": stored.version.version_id,
            "operations": [{"op": "remove_node", "id": "raise-gas"}],
        },
        max_response_bytes=700,
    )

    # Assert
    answer = _read_answer(result)
    assert answer["form_omitted"] is True
    assert [read["node"] for read in answer["rewired"]] == ["raise-coal"]
    assert answer["version_number"] == 2


def _build_loop_node(**fields: Any) -> dict[str, Any]:
    return {
        "kind": "loop_until",
        "max_passes": 3,
        "on_limit": "stop",
        "body": [
            {"kind": "step", "step": "workflow.solve", "id": "try"},
            _build_test_node(value=_build_read("try", "network")),
            _build_cost_node(input={"$loop_input": {}}),
        ],
        **fields,
    }


def _build_test_node(**fields: Any) -> dict[str, Any]:
    return {
        "kind": "finished_when",
        "condition": {"$compare": {"left": {"$pass_number": {}}, "operator": ">=", "right": 2}},
        "value": _build_read("solve", "network"),
        **fields,
    }


def _get_body(answer: dict[str, Any], loop_id: str = "raise-loop") -> list[dict[str, Any]]:
    body: list[dict[str, Any]] = _get_node(answer["form"]["steps"], loop_id)["body"]
    return body


def test_an_added_frame_brings_its_body_and_every_node_in_it_gets_an_id(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    frame = {
        "kind": "condition",
        "condition": {"$var": "is_gas"},
        "then": [_build_cost_node(), _build_loop_node()],
        "otherwise": [_build_cost_node(id="set-marginal-cost-2")],
    }

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, {"op": "add_node", "node": frame, "position": {"before": "save"}})
    )

    # Assert
    assert answer["ids"] == ["branch"]
    branch = _get_node(answer["form"]["steps"], "branch")
    assert _list_ids(branch["then"]) == ["set-marginal-cost", "loop"]
    assert _list_ids(branch["otherwise"]) == ["set-marginal-cost-2"]
    solve, test, cost = _get_node(branch["then"], "loop")["body"]
    assert (solve["id"], cost["id"]) == ("try", "set-marginal-cost-3")
    assert test["value"] == _build_read("try", "network")
    assert "input" not in branch["then"][0] and "input" not in solve
    assert [(read["node"], read["now"]) for read in answer["rewired"]] == [
        ("save", _build_read("branch"))
    ]


def test_an_added_for_each_starts_from_what_stands_above_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_years())
    frame = {
        "kind": "for_each",
        "items": _build_read("years-of-base"),
        "body": [_build_cost_node()],
    }

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, {"op": "add_node", "node": frame, "position": {"before": "save"}})
    )

    # Assert
    each = _get_node(answer["form"]["steps"], "each")
    assert "start" not in each
    assert _list_ids(each["body"]) == ["set-marginal-cost"]
    assert answer["rewired"] == [
        {
            "node": "save",
            "read": "input",
            "was": _build_read("years"),
            "now": _build_read("each"),
        }
    ]


def test_a_refusal_inside_an_added_frame_names_the_node_that_holds_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    dear = _build_cost_node(keywords={"generator": "gas", "cost_per_mwh": "dear"})

    # Act
    result = _edit(
        call_tool,
        stored,
        {
            "op": "add_node",
            "node": {"kind": "condition", "condition": True, "then": [dear], "otherwise": []},
            "position": {"before": "save"},
        },
    )

    # Assert
    assert "at step 'set-marginal-cost', parameter 'cost_per_mwh': " in _read_refusal(result)


def test_set_writes_the_condition_of_an_if(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    condition = {"$not": {"$var": "is_gas"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool, stored, {"op": "update_node", "id": "pick", "set": {"condition": condition}}
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "pick")["condition"] == condition


def test_set_writes_the_start_and_the_items_of_a_for_each(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_years())
    from_load = {"input": _build_read("load")}
    scale = _build_cost_node(id="scale", **from_load)
    again = {"kind": "step", "step": "workflow.list_years", "id": "again", **from_load}
    above = {"op": "add_node", "position": {"before": "years"}}
    fields = {"start": _build_read("scale"), "items": _build_read("again")}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {**above, "node": scale},
            {**above, "node": again},
            {"op": "update_node", "id": "years", "set": fields},
        )
    )

    # Assert
    years = _get_node(answer["form"]["steps"], "years")
    assert {name: years[name] for name in fields} == fields
    assert {(read["node"], read["read"]) for read in answer["rewired"]} == {
        ("years", "start"),
        ("years", "items"),
    }


def test_set_writes_the_limit_of_a_loop_until_and_what_it_does_there(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    limit = {"max_passes": 4, "on_limit": "continue"}
    read_the_result = {"input": _build_read("raise-loop", "value")}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "update_node", "id": "raise-loop", "set": limit},
            {"op": "update_node", "id": "save", "set": read_the_result},
        )
    )

    # Assert
    loop = _get_node(answer["form"]["steps"], "raise-loop")
    assert {name: loop[name] for name in limit} == limit


@pytest.mark.parametrize(
    "update", [{"set": {"start": None}}, {"clear": [{"field": "start"}]}], ids=["null", "clear"]
)
def test_a_for_each_with_its_start_cleared_starts_from_what_stands_above_it(
    call_tool: CallTool, update: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_years())
    move = {"op": "move_node", "id": "years-of-base", "position": {"after": "load"}}
    scale = _build_cost_node(id="scale", input=_build_read("load"))
    add = {"op": "add_node", "node": scale, "position": {"before": "years"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            move,
            add,
            {"op": "update_node", "id": "years", **update},
        )
    )

    # Assert
    assert "start" not in _get_node(answer["form"]["steps"], "years")
    assert {
        "node": "years",
        "read": "start",
        "was": _build_read("load"),
        "now": _build_read("scale"),
    } in answer["rewired"]


def test_a_finished_when_test_is_updated_by_its_loop_and_index(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    condition = _build_test_node()["condition"]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                "op": "update_node",
                "test": {"loop": "raise-loop", "index": 0},
                "set": {"condition": condition},
            },
        )
    )

    # Assert
    _, test, _ = _get_body(answer)
    assert test == _build_test_node(condition=condition)
    assert answer["rewired"] == [
        {
            "node": "raise-loop",
            "read": {"test": 0, "field": "condition"},
            "was": _build_read("solve", "is_feasible"),
            "now": {"$pass_number": {}},
        }
    ]


def test_a_finished_when_test_moves_among_the_steps_of_its_loop(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                "op": "move_node",
                "test": {"loop": "raise-loop", "index": 0},
                "position": {"after": "raise"},
            },
        )
    )

    # Assert
    assert [node.get("id", node["kind"]) for node in _get_body(answer)] == [
        "solve",
        "raise",
        "finished_when",
    ]
    assert answer["rewired"] == []


def test_an_added_test_is_named_by_its_index_and_answered_as_the_form_stands(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    later = _build_test_node(value=_build_read("raise"))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": later, "position": {"after": "raise"}},
            {
                "op": "update_node",
                "test": {"loop": "raise-loop", "index": 1},
                "set": {"value": {"$loop_input": {}}},
            },
            {"op": "remove_node", "test": {"loop": "raise-loop", "index": 0}},
            {"op": "update_node", "id": "raise-loop", "new_id": "top-up-loop"},
        )
    )

    # Assert
    body = _get_body(answer, "top-up-loop")
    assert [node.get("id", node["kind"]) for node in body] == ["solve", "raise", "finished_when"]
    assert body[2] == _build_test_node(value={"$loop_input": {}})
    assert answer["ids"] == [{"loop": "top-up-loop", "index": 0}]


def test_a_test_moves_to_a_loop_that_the_edit_added(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    frame = _build_loop_node(
        body=[_build_cost_node(id="cut"), _build_test_node(value=_build_read("cut"))]
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": frame, "position": {"before": "save"}},
            {
                "op": "add_node",
                "node": _build_test_node(value={"$loop_input": {}}),
                "position": {"start": {"frame": "raise-loop", "branch": "body"}},
            },
            {"op": "remove_node", "test": {"loop": "loop", "index": 0}},
            {
                "op": "move_node",
                "test": {"loop": "raise-loop", "index": 0},
                "position": {"before": "cut"},
            },
        )
    )

    # Assert
    assert _get_body(answer, "loop")[0] == _build_test_node(value={"$loop_input": {}})
    assert answer["ids"] == ["loop", {"loop": "loop", "index": 0}]


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        pytest.param(
            {"op": "remove_node", "test": {"loop": "years", "index": 0}},
            "the node 'years' is a for each, and only a loop until holds finished-when tests",
            id="for-each",
        ),
        pytest.param(
            {
                "op": "add_node",
                "node": _build_test_node(),
                "position": {"after": "raise-gas"},
            },
            "a finished-when test stands in the body of a loop until, and this position is in "
            "the body of the for each 'years'",
            id="position-in-a-for-each",
        ),
        pytest.param(
            {"op": "add_node", "node": _build_test_node()},
            "a finished-when test stands in the body of a loop until, and this position is in "
            "no loop",
            id="no-position",
        ),
    ],
)
def test_a_finished_when_test_outside_a_loop_until_is_refused(
    call_tool: CallTool, operation: dict[str, Any], message: str
) -> None:
    # Arrange
    stored = _store(_build_years())

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    assert _read_refusal(result).startswith(message)


@pytest.mark.parametrize(
    ("operations", "message"),
    [
        pytest.param(
            [{"op": "remove_node", "test": {"loop": "raise-loop", "index": 1}}],
            "the loop until 'raise-loop' has no test 1; it holds 1, and their indexes start at 0",
            id="no-such-index",
        ),
        pytest.param(
            [{"op": "remove_node", "test": {"loop": "raise-loop", "index": 0}}],
            "the workflow would be refused at step 'raise-loop': ",
            id="the-only-test",
        ),
        pytest.param(
            [
                {"op": "update_node", "id": "raise", "clear": [{"field": "input"}]},
                {"op": "remove_node", "id": "solve"},
            ],
            "the node 'raise-loop' reads 'solve.is_feasible' by name as the condition of its "
            "test 0, and this edit removes 'solve'; update test 0 of 'raise-loop'",
            id="reads-a-removed-node",
        ),
    ],
)
def test_an_operation_that_leaves_a_loop_without_a_sound_test_is_refused(
    call_tool: CallTool, operations: list[dict[str, Any]], message: str
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    assert _read_refusal(result).startswith(message)


def test_a_removed_body_step_takes_its_test_s_reads_when_the_edit_updates_the_test(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "solve"},
            {
                "op": "update_node",
                "test": {"loop": "raise-loop", "index": 0},
                "set": {
                    "condition": _build_test_node()["condition"],
                    "value": {"$loop_input": {}},
                },
            },
        )
    )

    # Assert
    assert _get_body(answer)[0] == _build_test_node(value={"$loop_input": {}})


def test_an_added_node_that_a_later_operation_removes_is_not_in_the_ids(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    add = {"op": "add_node", "position": {"before": "save"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {**add, "node": _build_cost_node(id="aside")},
            {**add, "node": _build_cost_node(id="kept")},
            {"op": "remove_node", "id": "aside"},
        )
    )

    # Assert
    assert answer["ids"] == ["kept"]


@pytest.mark.parametrize(
    "operation",
    [
        pytest.param(
            {"op": "remove_node", "id": "raise", "test": {"loop": "raise-loop", "index": 0}},
            id="a-node-and-a-test",
        ),
        pytest.param(
            {
                "op": "update_node",
                "test": {"loop": "raise-loop", "index": 0},
                "clear": [{"field": "condition"}],
            },
            id="clears-a-test",
        ),
        pytest.param({"op": "remove_node"}, id="names-nothing"),
    ],
)
def test_an_operation_that_names_neither_one_node_nor_one_test_is_refused(
    call_tool: CallTool, operation: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    assert "validation error" in _read_refusal(result)


def _build_aside(*, reader: str = "save") -> Workflow:
    """``cut`` names ``load`` as its input, past ``aside``, and what ``reader`` says reads
    ``cut`` by position."""
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("cut", set_marginal_cost, Output("load"), generator="gas", cost_per_mwh=1.0)
    )
    if reader == "raise-loop":
        body = (
            LoopBody()
            .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
            .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
            .add_step("raise", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
        )
        workflow.add_loop_until("raise-loop", max_passes=5, body=body)
    if reader == "pick":
        then = Branch().add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=6.0)
        workflow.add_variable("is_gas", bool, default=True)
        workflow.add_condition("pick", Var("is_gas"), then=then, otherwise=Branch())
    return workflow.add_step("save", save, as_new_version_of=Var("base"))


def _build_amounts() -> Workflow:
    """A function that takes no network, and a call that leaves its one parameter out."""
    amounts = (
        FunctionBody()
        .add_parameter("n", float, default=1.0)
        .add_step("double", read_objective, 1.0, amount=Var("n"))
        .set_result(Output("double"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("price", float, default=3.0)
        .add_function("amounts", amounts)
        .add_call("amount", "amounts")
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def test_an_argument_set_on_a_call_that_read_nothing_is_reported_and_so_is_its_clear(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_amounts())
    price = {"$var": "price"}
    read = {"node": "amount", "read": {"argument": "n"}}

    # Act
    given = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "update_node", "id": "amount", "set": {"arguments": {"n": price}}},
        )
    )
    cleared = _read_answer(
        _edit(
            call_tool,
            ProjectWorkflows.get(_PROJECT).open(_NAME),
            {"op": "update_node", "id": "amount", "clear": [{"argument": "n"}]},
        )
    )

    # Assert
    assert given["rewired"] == [{**read, "was": None, "now": price}]
    assert cleared["rewired"] == [{**read, "was": price, "now": None}]


def _build_two_functions() -> Workflow:
    """An input and a parameter of two functions share the name ``cost``."""
    top_up = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=Var("cost"))
        .set_result(Output("raise-coal"))
    )
    cut = (
        FunctionBody()
        .add_parameter("grid", Network)
        .add_parameter("cost", float, default=90.0)
        .add_step("cut-oil", set_marginal_cost, generator="oil", cost_per_mwh=Var("cost"))
        .set_result(Output("cut-oil"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("cost", float, default=5.0)
        .add_function("top-up", top_up)
        .add_function("cut", cut)
        .add_step("load", load, Var("base"))
        .add_step("raise-wind", set_marginal_cost, generator="wind", cost_per_mwh=Var("cost"))
        .add_call("first", "top-up")
        .add_call("second", "cut")
        .add_step("save", save, as_new_version_of=Var("base"))
    )


@pytest.mark.parametrize(
    ("step_id", "was", "now"),
    [
        pytest.param("raise-wind", {"$var": "cost"}, {"$param": "cost"}, id="an-input"),
        pytest.param(
            "raise-gas",
            {"$param": "cost", "function": "top-up"},
            {"$param": "cost", "function": "cut"},
            id="a-parameter",
        ),
    ],
)
def test_a_step_moved_to_where_a_name_means_another_value_reports_the_read(
    call_tool: CallTool, step_id: str, was: dict[str, Any], now: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_two_functions())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "move_node", "id": step_id, "position": {"start": {"function": "cut"}}},
        )
    )

    # Assert
    assert {
        "node": step_id,
        "read": {"keyword": "cost_per_mwh"},
        "was": was,
        "now": now,
    } in answer["rewired"]


def test_a_step_moved_between_loops_reports_which_loop_s_input_it_reads(
    call_tool: CallTool,
) -> None:
    # Arrange
    second = LoopBody().add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
    first = (
        LoopBody()
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
    )
    years = Output("years-of-base")
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years)
        .add_for_each("years", items=years, body=first, start=Output("load"))
        .add_for_each("again", items=years, body=second)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    position = {"start": {"frame": "again", "branch": "body"}}

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, {"op": "move_node", "id": "raise-gas", "position": position})
    )

    # Assert
    assert {
        "node": "raise-gas",
        "read": "input",
        "was": {"$loop_input": {}, "loop": "years"},
        "now": {"$loop_input": {}, "loop": "again"},
    } in answer["rewired"]


@pytest.mark.parametrize("value", [1.5, None], ids=["literal", "null"])
def test_a_removed_node_whose_input_is_a_plain_value_leaves_its_reader_that_value(
    call_tool: CallTool, value: float | None
) -> None:
    # Arrange
    workflow = (
        _build_costs()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_step("first", read_objective, value, amount=2.0)
        .add_step("second", read_objective, amount=3.0)
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(_edit(call_tool, stored, {"op": "remove_node", "id": "first"}))

    # Assert
    second = _get_node(answer["form"]["steps"], "second")
    assert "input" in second and second["input"] == value
    assert answer["pinned"] == [{"node": "second", "read": "input", "to": value}]
    assert answer["rewired"] == [
        {"node": "second", "read": "input", "was": _build_read("first"), "now": None}
    ]


def test_a_plain_value_that_a_reader_cannot_hold_is_refused_until_the_edit_updates_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = LoopBody().add_step("each-objective", read_objective, amount=3.0)
    workflow = (
        _build_years()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_step("first", read_objective, 1.5, amount=2.0)
        .add_for_each("add-up", items=Output("years-of-base"), body=body)
    )
    stored = _store(workflow)
    remove = {"op": "remove_node", "id": "first"}

    # Act
    refused = _edit(call_tool, stored, remove)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'add-up' would read 'objective' as its start where it read 'first', and no "
        "operation names it; update 'add-up' in the same edit to name what it reads"
    )
    update = {"op": "update_node", "id": "add-up", "set": {"start": _build_read("objective")}}
    assert not _edit(call_tool, stored, remove, update).is_error


@pytest.mark.parametrize(
    "last",
    [
        pytest.param(
            {"op": "move_node", "id": "raise-gas", "position": {"after": "raise-oil"}}, id="move"
        ),
        pytest.param({"op": "remove_node", "id": "raise-gas"}, id="remove"),
    ],
)
def test_a_node_that_leaves_two_places_in_one_edit_bridges_both(
    call_tool: CallTool, last: dict[str, Any]
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=70.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "move_node", "id": "raise-gas", "position": {"after": "raise-coal"}},
            last,
        )
    )

    # Assert
    reads = {read["node"]: (read["was"], read["now"]) for read in answer["rewired"]}
    assert reads["raise-coal"] == (_build_read("raise-gas"), _build_read("load"))
    assert "raise-oil" not in reads
    assert not any("input" in node for node in answer["form"]["steps"][1:])


def test_a_read_that_one_departure_moved_is_not_excused_by_a_later_one(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="raise-loop"))

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "move_node", "id": "cut", "position": {"after": "save"}},
        {"op": "update_node", "id": "cut", "set": {"input": _build_read("aside")}},
        {"op": "remove_node", "id": "cut"},
    )

    # Assert
    assert "the node 'raise-loop' would read 'aside' as its start" in _read_refusal(result)


@pytest.mark.parametrize("is_added_first", [True, False])
def test_a_node_is_replaced_by_an_add_and_a_removal_in_either_order(
    call_tool: CallTool, is_added_first: bool
) -> None:
    # Arrange
    stored = _store(_build_aside())
    new = _build_cost_node(id="new-cut")
    remove: dict[str, Any] = {"op": "remove_node", "id": "cut"}
    operations: list[dict[str, Any]] = (
        [{"op": "add_node", "node": new, "position": {"after": "cut"}}, remove]
        if is_added_first
        else [remove, {"op": "add_node", "node": new, "position": {"before": "save"}}]
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert "input" not in _get_node(answer["form"]["steps"], "save")
    assert answer["rewired"] == [
        {
            "node": "save",
            "read": "input",
            "was": _build_read("cut"),
            "now": _build_read("new-cut"),
        }
    ]
    assert [pin["node"] for pin in answer["pinned"]] == (["new-cut"] if is_added_first else [])


@pytest.mark.parametrize(
    "between",
    [
        pytest.param(
            {
                "op": "add_node",
                "node": _build_cost_node(id="kept", input=_build_read("load")),
                "position": {"before": "save"},
                "readers": "keep",
            },
            id="keep",
        ),
        pytest.param(
            {"op": "update_node", "id": "save", "set": {"input": _build_read("load")}},
            id="update",
        ),
    ],
)
def test_an_insert_leaves_a_read_that_the_agent_asked_for(
    call_tool: CallTool, between: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_aside())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            between,
            {
                "op": "add_node",
                "node": _build_cost_node(id="later"),
                "position": {"before": "save"},
            },
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "save")["input"] == _build_read("load")


@pytest.mark.parametrize("order", [("cut", "middle"), ("middle", "cut")])
def test_a_reader_takes_what_flowed_into_two_removed_nodes(
    call_tool: CallTool, order: tuple[str, str]
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("middle", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("aside", set_marginal_cost, Output("load"), generator="gas", cost_per_mwh=2.0)
        .add_step("cut", set_marginal_cost, Output("middle"), generator="gas", cost_per_mwh=1.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, *({"op": "remove_node", "id": step_id} for step_id in order))
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "save")["input"] == _build_read("load")


_FILL_BRANCH = {"end": {"frame": "pick", "branch": "otherwise"}}


@pytest.mark.parametrize(
    ("workflow", "removed", "message", "remedy"),
    [
        pytest.param(
            _build_aside(reader="raise-loop"),
            "cut",
            "the node 'raise-loop' would read 'aside' as its start where it read 'cut', and no "
            "operation names it; in the same edit, add or move the node that it should start "
            "from to directly above it, or leave",
            {
                "op": "add_node",
                "node": _build_cost_node(id="new", input=_build_read("load")),
                "position": {"before": "raise-loop"},
            },
            id="start",
        ),
        pytest.param(
            _build_aside(reader="raise-loop"),
            "cut",
            "the node 'raise-loop' would read 'aside' as its start",
            {"op": "move_node", "id": "aside", "position": {"before": "raise-loop"}},
            id="start-from-the-node-there",
        ),
        pytest.param(
            _build_aside(reader="raise-loop"),
            "raise",
            "the node 'raise-loop' would read 'solve' as what each pass passes on where it read "
            "'raise', and no operation names it; in the same edit, add or move the node that it "
            "should pass on to the end of its body, or leave",
            {
                "op": "add_node",
                "node": _build_cost_node(id="new", input={"$loop_input": {}}),
                "position": {"end": {"frame": "raise-loop", "branch": "body"}},
            },
            id="carry",
        ),
        pytest.param(
            _build_aside(reader="pick"),
            "cut",
            "the node 'pick' would read 'aside' as what its branch 'otherwise' gives where it "
            "read 'cut', and no operation names it; in the same edit, add or move the node that "
            "it should give to the end of that branch, or leave",
            {
                "op": "add_node",
                "node": _build_cost_node(id="new", input=_build_read("load")),
                "position": _FILL_BRANCH,
            },
            id="branch",
        ),
        pytest.param(
            _build_top_ups(),
            "raise-coal",
            "the function 'top-up' reads 'raise-coal' by name as its result, and this edit "
            "removes 'raise-coal'; give the function 'top-up' another result with "
            "update_function in the same edit",
            {"op": "update_function", "name": "top-up", "result": _build_read("raise-gas")},
            id="result",
        ),
    ],
)
def test_a_refused_read_names_a_remedy_that_the_edit_then_takes(
    call_tool: CallTool,
    workflow: Workflow,
    removed: str,
    message: str,
    remedy: dict[str, Any],
) -> None:
    # Arrange
    stored = _store(workflow)
    remove = {"op": "remove_node", "id": removed}

    # Act
    refused = _edit(call_tool, stored, remove)
    taken = _edit(call_tool, stored, remove, remedy)

    # Assert
    assert refused.is_error
    assert (
        _read_text(refused).removeprefix("Error executing tool edit_workflow: ").startswith(message)
    )
    _read_answer(taken)


@pytest.mark.parametrize(
    "remedy",
    [
        pytest.param({"op": "remove_node", "id": "raise-loop"}, id="remove-the-loop"),
        pytest.param(
            {
                "op": "update_node",
                "test": {"loop": "raise-loop", "index": 0},
                "set": {
                    "condition": {
                        "$compare": {"left": {"$pass_number": {}}, "operator": ">=", "right": 2}
                    },
                    "value": {"$loop_input": {}},
                },
            },
            id="update-the-test",
        ),
    ],
)
def test_a_test_that_reads_a_removed_node_is_refused_until_the_edit_acts_on_it(
    call_tool: CallTool, remedy: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="raise-loop"))
    remove = {"op": "remove_node", "id": "solve"}

    # Act
    refused = _edit(call_tool, stored, remove)

    # Assert
    assert _read_refusal(refused) == (
        "the node 'raise-loop' reads 'solve.is_feasible' by name as the condition of its test 0, "
        "and this edit removes 'solve'; update test 0 of 'raise-loop' to read another node, or "
        "remove 'raise-loop' too, in the same edit; nothing was saved"
    )
    assert not _edit(call_tool, stored, remove, remedy).is_error


@pytest.mark.parametrize("update", [{}, {"new_id": "top-up-loop"}], ids=["nothing", "a-new-id"])
def test_an_update_that_sets_nothing_does_not_let_the_edit_move_a_read(
    call_tool: CallTool, update: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="raise-loop"))

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "remove_node", "id": "cut"},
        {"op": "update_node", "id": "raise-loop", **update},
    )

    # Assert
    assert "would read 'aside' as its start" in _read_refusal(result)


@pytest.mark.parametrize("is_first", [True, False])
def test_readers_keep_above_an_if_whose_branches_name_their_inputs_changes_nothing(
    call_tool: CallTool, is_first: bool
) -> None:
    # Arrange
    then = Branch().add_step("load-then", load, Var("base"))
    otherwise = Branch().add_step("load-otherwise", load, Var("base"))
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
    )
    if not is_first:
        workflow.add_step("load", load, Var("base"))
    workflow.add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
    stored = _store(workflow.add_step("save", save, as_new_version_of=Var("base")))
    node = {"kind": "step", "step": "workflow.load", "id": "aside", "input": {"$var": "base"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": node, "position": {"before": "pick"}, "readers": "keep"},
        )
    )

    # Assert
    assert answer["pinned"] == answer["rewired"] == []


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        pytest.param(
            {
                "id": "first",
                "set": {"input": _build_read("load"), "arguments": {"net": _build_read("load")}},
            },
            "the edit of 'first' names its input twice, as 'input' and as 'net'",
            id="call-input-twice",
        ),
        pytest.param(
            {
                "id": "raise-gas",
                "set": {"input": {"$param": "net"}, "keywords": {"net": {"$param": "net"}}},
            },
            "the edit of 'raise-gas' names its input twice, as 'input' and as 'net'",
            id="step-input-twice",
        ),
        pytest.param(
            {
                "id": "raise-gas",
                "set": {"input": {"$param": "net"}},
                "clear": [{"keyword": "net"}],
            },
            "the edit of 'raise-gas' both sets and clears its input",
            id="set-and-clear",
        ),
        pytest.param(
            {"id": "amount", "set": {"input": _build_read("load")}},
            "the call 'amount' takes no input: its function 'amounts' takes no network first",
            id="no-input",
        ),
    ],
)
def test_an_input_that_an_update_would_drop_is_refused(
    call_tool: CallTool, operation: dict[str, Any], message: str
) -> None:
    # Arrange
    is_amount = operation["id"] == "amount"
    stored = _store(_build_amounts() if is_amount else _build_top_ups())

    # Act
    result = _edit(call_tool, stored, {"op": "update_node", **operation})

    # Assert
    assert _read_refusal(result).startswith(message)


@pytest.mark.parametrize(
    "update", [{"clear": [{"field": "input"}]}, {"set": {"input": _build_read("load")}}]
)
def test_a_pin_that_a_later_operation_took_over_is_not_reported(
    call_tool: CallTool, update: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_aside())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            {"op": "update_node", "id": "save", **update},
            {"op": "remove_node", "id": "aside"},
        )
    )

    # Assert
    assert answer["pinned"] == []


def test_a_pin_that_the_place_of_its_node_came_to_give_is_not_reported(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_aside())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            {"op": "remove_node", "id": "aside"},
        )
    )

    # Assert
    assert "input" not in _get_node(answer["form"]["steps"], "save")
    assert answer["pinned"] == []


def test_a_pinned_read_follows_a_rename_and_leaves_with_its_node(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_aside())
    remove: dict[str, Any] = {"op": "remove_node", "id": "cut"}
    rename = {"op": "update_node", "id": "load", "new_id": "load-base"}

    # Act
    result = _edit(call_tool, stored, remove, {"op": "remove_node", "id": "save"})
    answer = _read_answer(
        _edit(
            call_tool,
            ProjectWorkflows.get(_PROJECT).save(
                stored.workflow,
                title="Again",
                expected_version_id=_read_answer(result)["version_id"],
            ),
            remove,
            rename,
            {"op": "update_node", "id": "save", "new_id": "save-it"},
        )
    )

    # Assert
    assert _read_answer(result)["pinned"] == []
    read = {"node": "save-it", "read": "input"}
    assert answer["pinned"] == [{**read, "to": _build_read("load-base")}]
    assert answer["rewired"] == [
        {**read, "was": _build_read("cut"), "now": _build_read("load-base")}
    ]


def test_a_moved_node_that_the_edit_pinned_reads_what_stands_above_its_new_place(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = _build_aside().add_step("second-save", save, Output("load"), title="Second")
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            {"op": "move_node", "id": "save", "position": {"after": "load"}},
            {"op": "move_node", "id": "save", "position": {"after": "aside"}},
        )
    )

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps) == ["load", "aside", "save", "second-save"]
    assert "input" not in _get_node(steps, "save")
    assert answer["pinned"] == []


def test_readers_keep_above_an_if_with_a_read_the_edit_pinned_keeps_it_for_good(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="pick"))
    fill = {
        "op": "add_node",
        "node": _build_cost_node(id="fill", input=_build_read("load")),
        "position": _FILL_BRANCH,
    }
    above = {"op": "add_node", "position": {"before": "pick"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            fill,
            {**above, "node": _build_cost_node(id="kept"), "readers": "keep"},
            {**above, "node": _build_cost_node(id="later")},
        )
    )

    # Assert
    pick = _get_node(answer["form"]["steps"], "pick")
    assert pick["then"][0]["input"] == pick["otherwise"][0]["input"] == _build_read("load")
    assert [pin["node"] for pin in answer["pinned"]] == ["raise-gas"]


def test_an_insert_above_an_if_joins_the_reads_in_its_branches_that_the_edit_pinned(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="pick"))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "cut"},
            {
                "op": "add_node",
                "node": _build_cost_node(id="new-cut"),
                "position": {"before": "pick"},
            },
        )
    )

    # Assert
    pick = _get_node(answer["form"]["steps"], "pick")
    assert "input" not in pick["then"][0]
    assert answer["pinned"] == []
    assert {(read["node"], str(read["now"])) for read in answer["rewired"]} == {
        ("raise-gas", str(_build_read("new-cut"))),
        ("pick", str(_build_read("new-cut"))),
    }


_OTHER_INPUT_STEPS = """\
from tz_ps_workflow import Recovery, step


@step(name="inputs.build_amount", version=1, recovery=Recovery.RECOMPUTE)
def build_amount(*, amount: float) -> float | None:
    return amount


@step(name="inputs.add_amount", version=1, recovery=Recovery.RECOMPUTE)
def add_amount(objective: float | None = None, amount: float = 1.0) -> float | None:
    return amount if objective is None else objective + amount
"""


@pytest.fixture()
def other_input_steps(install_step_package: InstallStepPackage) -> Any:
    """Steps that take no input, or take one that has a default, which the built-in and the
    shared test steps lack."""
    install_step_package(
        "input-steps", {"input_steps": _OTHER_INPUT_STEPS}, {"inputs": "input_steps"}
    )
    return importlib.import_module("input_steps")


def _build_call_with_no_input() -> Workflow:
    body = (
        FunctionBody()
        .add_parameter("cost", float)
        .add_parameter("net", Network)
        .add_step(
            "raise-in-function",
            set_marginal_cost,
            Var("net"),
            generator="oil",
            cost_per_mwh=Var("cost"),
        )
        .set_result(Output("raise-in-function"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("raise-oil", body)
        .add_step("load", load, Var("base"))
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_call("aside", "raise-oil", cost=1.0, net=Output("load"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_step_with_no_input(steps: Any) -> Workflow:
    return (
        Workflow(_NAME)
        .add_step("raise-gas", read_objective, 1.0, amount=2.0)
        .add_step("aside", steps.build_amount, amount=3.0)
        .add_step("raise-coal", read_objective, amount=4.0)
    )


@pytest.mark.parametrize(
    "leave",
    [
        pytest.param({"op": "remove_node", "id": "aside"}, id="remove"),
        pytest.param(
            {"op": "move_node", "id": "aside", "position": {"after": "raise-coal"}}, id="move"
        ),
    ],
)
@pytest.mark.parametrize("kind", ["call", "step"])
def test_a_node_that_takes_no_input_leaves_no_read_to_the_node_below(
    call_tool: CallTool, other_input_steps: Any, kind: str, leave: dict[str, Any]
) -> None:
    # Arrange
    workflow = (
        _build_call_with_no_input()
        if kind == "call"
        else _build_step_with_no_input(other_input_steps)
    )
    stored = _store(workflow)
    update = {"op": "update_node", "id": "raise-coal", "set": {"input": _build_read("raise-gas")}}

    # Act
    refused = _edit(call_tool, stored, leave)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'raise-coal' would read 'raise-gas' as its input where it read 'aside', and "
        "no operation names it; update 'raise-coal' in the same edit"
    )
    _read_answer(_edit(call_tool, stored, update, leave))


@pytest.mark.parametrize("is_added_first", [True, False])
def test_a_node_that_takes_no_input_is_replaced_by_an_add_and_a_removal_in_either_order(
    call_tool: CallTool, is_added_first: bool
) -> None:
    # Arrange
    stored = _store(_build_call_with_no_input())
    call = {
        "kind": "call",
        "id": "new",
        "function": "raise-oil",
        "arguments": {"cost": 2, "net": _build_read("load")},
    }
    anchor = "aside" if is_added_first else "raise-gas"
    add = {"op": "add_node", "node": call, "position": {"after": anchor}}
    remove = {"op": "remove_node", "id": "aside"}

    # Act
    operations = (add, remove) if is_added_first else (remove, add)
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert {
        "node": "raise-coal",
        "read": "input",
        "was": _build_read("aside"),
        "now": _build_read("new"),
    } in answer["rewired"]
    assert answer["pinned"] == []


@pytest.mark.parametrize("order", [("aside", "middle"), ("middle", "aside")])
def test_a_node_below_a_removed_node_that_takes_no_input_hands_nothing_on_when_removed_too(
    call_tool: CallTool, other_input_steps: Any, order: tuple[str, str]
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_step("raise-gas", read_objective, 1.0, amount=2.0)
        .add_step("aside", other_input_steps.build_amount, amount=3.0)
        .add_step("middle", read_objective, amount=5.0)
        .add_step("raise-coal", read_objective, amount=4.0)
    )
    stored = _store(workflow)

    # Act
    result = _edit(call_tool, stored, *({"op": "remove_node", "id": node} for node in order))

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'raise-coal' would read 'raise-gas' as its input where it read 'middle'"
    )


@pytest.mark.parametrize("readers", ["follow", "keep"])
def test_a_node_added_above_a_first_node_whose_input_has_a_default_is_read_by_it(
    call_tool: CallTool, other_input_steps: Any, readers: str
) -> None:
    # Arrange
    workflow = Workflow(_NAME).add_step("first", other_input_steps.add_amount, amount=2.0)
    stored = _store(workflow)
    node = {"kind": "step", "step": "inputs.build_amount", "id": "new", "keywords": {"amount": 5}}
    add = {"op": "add_node", "node": node, "position": {"before": "first"}}

    # Act
    result = _edit(call_tool, stored, {**add, "readers": readers})

    # Assert
    if readers == "keep":
        assert _read_refusal(result).startswith(
            "the step 'first' has no node above it, so it reads nothing that it could keep; "
            "send readers \"follow\" to let it read 'new'"
        )
        result = _edit(call_tool, stored, {**add, "readers": "follow"})
    assert _read_answer(result)["rewired"] == [
        {"node": "first", "read": "input", "was": None, "now": _build_read("new")}
    ]


@pytest.mark.parametrize(
    "removed",
    [
        pytest.param(("first",), id="the-first-node"),
        pytest.param(("first", "objective"), id="and-then-the-node-above-it"),
    ],
)
def test_a_node_whose_input_is_null_leaves_the_node_below_the_null_as_the_first_node(
    call_tool: CallTool, removed: tuple[str, ...]
) -> None:
    # Arrange
    workflow = Workflow(_NAME)
    if len(removed) > 1:
        workflow.add_step("objective", read_objective, 9.0, amount=2.0)
    workflow.add_step("first", read_objective, None, amount=2.0)
    workflow.add_step("second", read_objective, amount=3.0)
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, *({"op": "remove_node", "id": node} for node in removed))
    )

    # Assert
    second = _get_node(answer["form"]["steps"], "second")
    assert "input" in second and second["input"] is None
    assert answer["pinned"] == [{"node": "second", "read": "input", "to": None}]
    assert answer["rewired"] == [
        {"node": "second", "read": "input", "was": _build_read("first"), "now": None}
    ]


def _build_removal(node_id: str) -> dict[str, Any]:
    return {"op": "remove_node", "id": node_id}


def _build_move(node_id: str, **position: Any) -> dict[str, Any]:
    return {"op": "move_node", "id": node_id, "position": position}


def _build_objective_add(
    node_id: str, *, readers: str = "follow", **position: Any
) -> dict[str, Any]:
    node = {
        "kind": "step",
        "step": "testing.carry_objective",
        "id": node_id,
        "keywords": {"amount": 1},
    }
    return {"op": "add_node", "node": node, "position": position, "readers": readers}


def _read_rewired(answer: dict[str, Any]) -> dict[str, tuple[Any, Any]]:
    return {read["node"]: (read["was"], read["now"]) for read in answer["rewired"]}


def _build_chain(steps: Any, *nodes: str) -> Workflow:
    """A node whose id starts with ``aside`` takes no input. The first of the others names its
    own, and each one after it reads by position."""
    workflow = Workflow(_NAME)
    given: tuple[float, ...] = (9.0,)
    for node in nodes:
        if node.startswith("aside"):
            workflow.add_step(node, steps.build_amount, amount=3.0)
        else:
            workflow.add_step(node, read_objective, *given, amount=2.0)
            given = ()
    return workflow


def _list_orders(*operations: Any) -> list[Any]:
    """The operations, in both orders, as the cases of a test."""
    return [
        pytest.param(list(operations), id="in-order"),
        pytest.param(list(reversed(operations)), id="reversed"),
    ]


@pytest.mark.parametrize("value", [7.0, None], ids=["literal", "null"])
@pytest.mark.parametrize("order", [("aside", "first"), ("first", "aside")], ids="-".join)
@pytest.mark.parametrize("leave", ["remove", "move"])
def test_a_plain_value_is_not_handed_past_a_node_that_takes_no_input(
    call_tool: CallTool,
    other_input_steps: Any,
    value: float | None,
    order: tuple[str, str],
    leave: str,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_step("base", read_objective, 9.0, amount=2.0)
        .add_step("first", read_objective, value, amount=2.0)
        .add_step("aside", other_input_steps.build_amount, amount=3.0)
        .add_step("coal", read_objective, amount=2.0)
    )
    stored = _store(workflow)

    # Act
    result = _edit(
        call_tool,
        stored,
        *(
            _build_removal(node) if leave == "remove" else _build_move(node, after="coal")
            for node in order
        ),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'coal' would read 'base' as its input where it read 'aside', and no operation "
        "names it; update 'coal' in the same edit to name what it reads"
    )


def _build_pick(steps: Any, *, is_named: bool) -> Workflow:
    """An If that takes nothing from ``aside`` above it: each branch starts with a node that
    names its own input, or with one that takes none."""
    workflow = _build_chain(steps, "gas", "aside").add_variable("is_gas", bool, default=True)
    then, otherwise = Branch(), Branch()
    if is_named:
        then.add_step("first", read_objective, 5.0, amount=2.0)
        otherwise.add_step("second", read_objective, 6.0, amount=2.0)
    else:
        then.add_step("first", steps.build_amount, amount=2.0)
        otherwise.add_step("second", steps.build_amount, amount=2.0)
    return workflow.add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise).add_step(
        "coal", read_objective, amount=2.0
    )


@pytest.mark.parametrize(
    "operations",
    [
        *_list_orders(_build_removal("aside"), _build_removal("pick")),
        pytest.param([_build_removal("pick")], id="remove-alone"),
        pytest.param([_build_move("pick", after="coal")], id="move-alone"),
        pytest.param([_build_removal("aside"), _build_move("pick", after="coal")], id="move"),
    ],
)
@pytest.mark.parametrize("is_named", [True, False], ids=["named", "no-input"])
def test_an_if_that_reads_nothing_from_above_hands_nothing_to_the_node_below(
    call_tool: CallTool, other_input_steps: Any, is_named: bool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_pick(other_input_steps, is_named=is_named))

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith("the node 'coal' would read ")
    assert "as its input where it read 'pick', and no operation names it" in refusal


def _build_half_pick(steps: Any) -> Workflow:
    """An If that takes ``gas`` in ``otherwise`` alone."""
    then = (
        Branch()
        .add_step("aside", steps.build_amount, amount=2.0)
        .add_step("first", read_objective, amount=2.0)
    )
    otherwise = Branch().add_step("second", read_objective, amount=2.0)
    return (
        _build_chain(steps, "gas")
        .add_variable("is_gas", bool, default=True)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("coal", read_objective, amount=2.0)
        .add_step("last", read_objective, amount=2.0)
    )


def test_an_if_hands_on_what_one_branch_takes_after_the_other_lost_its_input(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_half_pick(other_input_steps))
    remove, move = _build_removal("aside"), _build_move("pick", after="last")

    # Act
    moved_first = _edit(call_tool, stored, move, remove)
    removed_first = _edit(call_tool, stored, remove, move)

    # Assert
    assert moved_first.is_error
    assert "the node 'first' would read 'last' as its input" in _read_text(moved_first)
    reads = _read_rewired(_read_answer(removed_first))
    assert reads["coal"] == (_build_read("pick"), _build_read("gas"))
    assert reads["first"] == (_build_read("aside"), _build_read("last"))


@pytest.mark.parametrize("is_aside_first", [True, False])
def test_an_if_removed_after_a_node_left_its_branch_leaves_what_its_other_branch_took(
    call_tool: CallTool, other_input_steps: Any, is_aside_first: bool
) -> None:
    # Arrange
    stored = _store(_build_half_pick(other_input_steps))
    aside = [_build_removal("aside")] if is_aside_first else []

    # Act
    answer = _read_answer(_edit(call_tool, stored, *aside, _build_removal("pick")))

    # Assert
    assert _read_rewired(answer) == {"coal": (_build_read("pick"), _build_read("gas"))}


@pytest.mark.parametrize("explicit", [True, False], ids=["its-own-input", "what-flows-in"])
def test_an_if_does_not_hand_on_an_input_that_came_from_inside_its_branch(
    call_tool: CallTool, other_input_steps: Any, explicit: bool
) -> None:
    # Arrange
    then = (
        Branch()
        .add_step("cut", read_objective, *((5.0,) if explicit else ()), amount=2.0)
        .add_step("first", read_objective, amount=2.0)
    )
    otherwise = Branch().add_step("second", other_input_steps.build_amount, amount=2.0)
    workflow = (
        _build_chain(other_input_steps, "gas")
        .add_variable("is_gas", bool, default=True)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("coal", read_objective, amount=2.0)
    )
    stored = _store(workflow)

    # Act
    result = _edit(call_tool, stored, _build_removal("cut"), _build_removal("pick"))

    # Assert
    if explicit:
        assert "the node 'coal' would read 'gas' as its input" in _read_refusal(result)
    else:
        assert _read_rewired(_read_answer(result))["coal"][1] == _build_read("gas")


def _build_cut_pick(steps: Any, *, is_read_twice: bool) -> Workflow:
    """``cut``, above the If, names ``gas`` as its input, past ``aside``. Both branches read
    ``cut``, or ``then`` alone."""
    then = (
        Branch()
        .add_step("first", read_objective, amount=2.0)
        .add_step("next", read_objective, amount=2.0)
    )
    otherwise = Branch()
    if is_read_twice:
        otherwise.add_step("second", read_objective, amount=2.0)
    else:
        otherwise.add_step("second", steps.build_amount, amount=2.0)
    return (
        _build_chain(steps, "gas", "aside")
        .add_variable("is_gas", bool, default=True)
        .add_step("cut", read_objective, Output("gas"), amount=2.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("coal", read_objective, amount=2.0)
    )


@pytest.mark.parametrize("order", [("cut", "first", "pick"), ("first", "cut", "pick")])
def test_an_if_hands_on_what_flowed_into_it_after_the_first_node_of_its_branch_left(
    call_tool: CallTool, other_input_steps: Any, order: tuple[str, ...]
) -> None:
    # Arrange
    stored = _store(_build_cut_pick(other_input_steps, is_read_twice=False))

    # Act
    answer = _read_answer(_edit(call_tool, stored, *(_build_removal(node) for node in order)))

    # Assert
    assert _read_rewired(answer) == {"coal": (_build_read("pick"), _build_read("gas"))}


def test_an_if_whose_branches_came_to_read_two_things_hands_on_neither(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_cut_pick(other_input_steps, is_read_twice=True))
    start = {"frame": "pick", "branch": "then"}

    # Act
    result = _edit(
        call_tool,
        stored,
        _build_removal("cut"),
        _build_objective_add("new", start=start),
        _build_removal("pick"),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'coal' would read 'aside' as its input where it read 'pick', and no operation "
        "names it"
    )


@pytest.mark.parametrize("is_moved_first", [True, False])
def test_a_moved_node_that_then_loses_the_node_above_it_hands_nothing_on(
    call_tool: CallTool, other_input_steps: Any, is_moved_first: bool
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "mid", "aside", "coal", "save-it"))
    move, remove = _build_move("mid", before="coal"), _build_removal("aside")

    # Act
    result = _edit(
        call_tool,
        stored,
        *((move, remove) if is_moved_first else (remove, move)),
        _build_removal("mid"),
    )

    # Assert
    if is_moved_first:
        assert "the node 'coal' would read 'gas' as its input" in _read_refusal(result)
    else:
        # Here ``mid`` reads ``gas`` by position at the place it was put, and hands that on.
        assert _read_rewired(_read_answer(result))["coal"][1] == _build_read("gas")


@pytest.mark.parametrize("is_removed_first", [True, False])
def test_readers_keep_is_refused_where_the_node_that_left_took_no_input(
    call_tool: CallTool, other_input_steps: Any, is_removed_first: bool
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "aside", "mid", "coal"))
    remove = _build_removal("aside")
    keep = _build_objective_add("new", readers="keep", before="mid")
    rest = ({"op": "update_node", "id": "gas", "new_id": "gas-2"}, _build_removal("mid"))

    # Act
    result = _edit(
        call_tool, stored, *((remove, keep) if is_removed_first else (keep, remove)), *rest
    )

    # Assert
    refusal = _read_refusal(result)
    if is_removed_first:
        assert refusal.startswith(
            "the step 'mid' stood below a node that took no input, so it reads nothing that it "
            "could keep; send readers \"follow\" to let it read 'new'"
        )
    else:
        assert refusal.startswith("the node 'new' would read 'gas-2' as its input")


def test_a_node_moved_away_from_its_gap_takes_and_hands_on_what_stands_at_its_new_place(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    chain = _build_chain(other_input_steps, "gas", "aside", "mid", "coal", "oil", "wind")
    stored = _store(chain)
    remove, remove_mid = _build_removal("aside"), _build_removal("mid")
    add_x = _build_objective_add("x", before="wind")
    add_y = _build_objective_add("y", before="coal")
    move = _build_move("mid", before="wind")

    # Act
    added_below_the_gap = _edit(call_tool, stored, remove, add_x, add_y, move, remove_mid)
    answer = _read_answer(_edit(call_tool, stored, remove, add_x, move, add_y, remove_mid))

    # Assert
    assert added_below_the_gap.is_error
    assert "the node 'y' would read 'gas' as its input" in _read_text(added_below_the_gap)
    assert _list_ids(answer["form"]["steps"]) == ["gas", "y", "coal", "oil", "x", "wind"]
    assert _read_rewired(answer) == {
        "coal": (_build_read("mid"), _build_read("y")),
        "wind": (_build_read("oil"), _build_read("x")),
    }
    assert answer["pinned"] == []


@pytest.mark.parametrize(
    "release",
    [
        pytest.param({"op": "update_node", "id": "mid", "clear": [{"field": "input"}]}, id="clear"),
        pytest.param(_build_move("mid", after="gas"), id="move-to-its-place"),
    ],
)
def test_a_node_told_to_read_by_position_hands_on_what_stands_above_it(
    call_tool: CallTool, other_input_steps: Any, release: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "aside", "mid", "coal"))
    remove = [_build_removal("aside"), release]

    # Act
    kept = _edit(call_tool, stored, _build_removal("aside"), _build_removal("mid"))
    answer = _read_answer(_edit(call_tool, stored, *remove, _build_removal("mid")))

    # Assert
    assert "the node 'coal' would read 'gas' as its input" in _read_text(kept)
    assert _read_rewired(answer) == {"coal": (_build_read("mid"), _build_read("gas"))}


@pytest.mark.parametrize(
    "operation",
    [
        pytest.param(
            {"op": "update_node", "id": "mid", "set": {"keywords": {"amount": 5}}}, id="keyword"
        ),
        pytest.param({"op": "update_node", "id": "coal", "new_id": "coal-2"}, id="another-node"),
    ],
)
@pytest.mark.parametrize("is_last", [True, False])
def test_an_operation_that_leaves_the_input_out_does_not_fill_a_gap(
    call_tool: CallTool, other_input_steps: Any, operation: dict[str, Any], is_last: bool
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "aside", "mid", "coal"))
    remove = _build_removal("aside")

    # Act
    result = _edit(call_tool, stored, *((remove, operation) if is_last else (operation, remove)))

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith("the node 'mid' would read 'gas' as its input ")
    assert "update 'mid' in the same edit to name what it reads" in refusal


@pytest.mark.parametrize("is_replaced", [True, False])
def test_a_first_node_whose_input_has_a_default_is_not_left_to_it_unseen(
    call_tool: CallTool, other_input_steps: Any, is_replaced: bool
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_step("aside", other_input_steps.build_amount, amount=3.0)
        .add_step("first", other_input_steps.add_amount, amount=2.0)
    )
    stored = _store(workflow)
    node = {"kind": "step", "step": "inputs.build_amount", "id": "new", "keywords": {"amount": 5}}
    add = {"op": "add_node", "node": node, "position": {"before": "first"}}

    # Act
    result = _edit(call_tool, stored, _build_removal("aside"), *([add] if is_replaced else []))

    # Assert
    if is_replaced:
        assert _read_rewired(_read_answer(result)) == {
            "first": (_build_read("aside"), _build_read("new"))
        }
    else:
        assert _read_refusal(result).startswith(
            "the node 'first' would read nothing as its input where it read 'aside'"
        )


@pytest.mark.parametrize("order", [("cut", "carry-on"), ("carry-on", "cut")], ids="-".join)
def test_the_end_of_a_loop_s_body_loses_what_it_passes_on_in_either_order(
    call_tool: CallTool, other_input_steps: Any, order: tuple[str, str]
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("kept", read_objective, amount=1.0)
        .add_step("cut", other_input_steps.build_amount, amount=1.0)
        .add_step("carry-on", read_objective, amount=1.0)
    )
    workflow = (
        _build_years()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_for_each("add-up", items=Output("years-of-base"), body=body)
    )
    stored = _store(workflow)
    end = {"frame": "add-up", "branch": "body"}

    # Act
    refused = _edit(call_tool, stored, *(_build_removal(node) for node in order))
    replaced = _edit(
        call_tool,
        stored,
        *(_build_removal(node) for node in order),
        {"op": "update_node", "id": "add-up", "new_id": "add-up-2"},
        _build_objective_add("new", end=end | {"frame": "add-up-2"}),
    )

    # Assert
    assert refused.is_error
    assert (
        "the node 'add-up' would read 'kept' as what each pass passes on where it read 'carry-on'"
    ) in _read_text(refused)
    assert _read_rewired(_read_answer(replaced))["add-up-2"] == (
        _build_read("carry-on"),
        _build_read("new"),
    )


def test_a_copy_of_a_node_with_no_input_left_needs_one_too(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "aside", "mid", "coal"))
    operations = [
        _build_removal("aside"),
        {"op": "duplicate_node", "id": "mid"},
        {"op": "update_node", "id": "mid", "set": {"input": _build_read("gas")}},
    ]
    update = {"op": "update_node", "id": "mid-2", "set": {"input": _build_read("gas")}}

    # Act
    refused = _edit(call_tool, stored, *operations)
    taken = _edit(call_tool, stored, *operations, update)

    # Assert
    assert refused.is_error
    assert (
        "the node 'mid-2' would read 'mid' as its input in place of a node that left, and no "
        "operation says what it reads instead; update 'mid-2'"
    ) in _read_text(refused)
    _read_answer(taken)


def test_a_node_added_and_removed_in_one_edit_leaves_the_read_below_as_it_was(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "coal"))
    node = {"kind": "step", "step": "inputs.build_amount", "id": "new", "keywords": {"amount": 5}}
    add = {"op": "add_node", "node": node, "position": {"before": "coal"}}

    # Act
    answer = _read_answer(_edit(call_tool, stored, add, _build_removal("new")))

    # Assert
    assert answer["rewired"] == answer["pinned"] == []


def test_a_stored_null_that_the_edit_cleared_is_not_left_to_a_default(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    workflow = Workflow(_NAME).add_step("first", other_input_steps.add_amount, None, amount=2.0)
    stored = _store(workflow)
    node = {"kind": "step", "step": "inputs.build_amount", "id": "new", "keywords": {"amount": 5}}

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "add_node", "node": node, "position": {"before": "first"}},
        {"op": "update_node", "id": "first", "clear": [{"field": "input"}]},
        _build_removal("new"),
    )

    # Assert
    assert "the node 'first' would read nothing as its input" in _read_refusal(result)


@pytest.mark.parametrize("is_direct", [True, False], ids=["itself", "through-another"])
def test_a_removed_node_that_an_update_made_to_read_itself_hands_nothing_on(
    call_tool: CallTool, other_input_steps: Any, is_direct: bool
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "mid", "coal", "last"))
    reads = {"mid": "mid", "coal": "mid"} if is_direct else {"mid": "coal", "coal": "mid"}

    # Act
    result = _edit(
        call_tool,
        stored,
        *(
            {"op": "update_node", "id": node, "set": {"input": _build_read(read)}}
            for node, read in reads.items()
        ),
        _build_removal("mid"),
        _build_removal("coal"),
    )

    # Assert
    assert "the node 'last' would read 'gas' as its input" in _read_refusal(result)


@pytest.mark.parametrize("order", [("cut", "aside"), ("aside", "cut")], ids="-".join)
def test_a_loop_until_starts_from_what_its_place_came_to_give_in_either_order(
    call_tool: CallTool, order: tuple[str, str]
) -> None:
    # Arrange
    stored = _store(_build_aside(reader="raise-loop"))

    # Act
    answer = _read_answer(_edit(call_tool, stored, *(_build_removal(node) for node in order)))

    # Assert
    assert _read_rewired(answer) == {"raise-loop": (_build_read("cut"), _build_read("load"))}


@pytest.mark.parametrize("order", [("cut", "each"), ("each", "cut")], ids="-".join)
def test_two_removals_leave_a_reader_past_a_loop_the_same_in_either_order(
    call_tool: CallTool, order: tuple[str, str]
) -> None:
    # Arrange
    body = LoopBody().add_step("in-each", read_objective, amount=1.0)
    workflow = (
        _build_years()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_step("cut", read_objective, 7.0, amount=2.0)
        .add_for_each("each", items=Output("years-of-base"), body=body)
        .add_step("last", read_objective, amount=2.0)
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(_edit(call_tool, stored, *(_build_removal(node) for node in order)))

    # Assert
    assert _get_node(answer["form"]["steps"], "last")["input"] == 7.0


def test_readers_keep_is_refused_where_the_node_below_cannot_hold_a_plain_value(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = LoopBody().add_step("in-each", read_objective, amount=1.0)
    workflow = (
        _build_years()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_step("cut", read_objective, 7.0, amount=2.0)
        .add_for_each("each", items=Output("years-of-base"), body=body)
    )
    stored = _store(workflow)

    # Act
    result = _edit(
        call_tool,
        stored,
        _build_removal("cut"),
        _build_objective_add("new", readers="keep", before="each"),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the for each 'each' holds a read alone as its input, so it cannot keep the value 7.0; "
        "send readers \"follow\" to let it read 'new'"
    )


@pytest.mark.parametrize(
    "operation",
    [
        pytest.param({"id": "raise"}, id="missing"),
        pytest.param({"op": "delete_node", "id": "raise"}, id="unknown"),
        pytest.param({"op": ["remove_node"], "id": "raise"}, id="not-a-name"),
        pytest.param(
            {"op": "remove_node:test", "test": {"loop": "raise-loop", "index": 0}}, id="a-tag"
        ),
    ],
)
def test_an_operation_with_no_known_op_is_refused_naming_each_one(
    call_tool: CallTool, operation: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    refusal = _read_refusal(result)
    assert (
        "'op' is one of 'add_node', 'update_node', 'move_node', 'duplicate_node', "
        "'remove_node', 'set_inputs', 'add_function', 'update_function' and 'remove_function'"
    ) in refusal
    assert "tag" not in refusal.partition("[type=")[0]


def _build_stages() -> Workflow:
    """``stage`` gives a member of an enum, and each pass of ``settle`` carries one."""
    body = (
        LoopBody()
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("again", load, Var("base"))
        .add_step("tag", get_stage, generator="gas")
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_loop_until("settle", max_passes=3, body=body)
        .add_step("save", save, Output("load"), as_new_version_of=Var("base"))
    )


def _build_empty_if(**fields: Any) -> dict[str, Any]:
    condition = {"$var": "is_gas"}
    return {"kind": "condition", "condition": condition, "then": [], "otherwise": [], **fields}


def _build_is_final(read: dict[str, Any]) -> dict[str, Any]:
    return {"$compare": {"left": read, "operator": "==", "right": "final"}}


@pytest.mark.parametrize(
    "position",
    [
        pytest.param({"after": "stage"}, id="after-a-step"),
        pytest.param({"start": {"frame": "settle", "branch": "body"}}, id="start-of-a-loop"),
        pytest.param({"after": "settle"}, id="after-a-loop"),
    ],
)
def test_an_added_frame_knows_the_type_of_what_flows_into_it(
    call_tool: CallTool, position: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_stages())
    later = _build_empty_if(id="is-final", condition=_build_is_final(_build_read("choose")))
    frame = _build_empty_if(id="outer", then=[_build_empty_if(id="choose"), later])

    # Act
    result = _edit(call_tool, stored, {"op": "add_node", "node": frame, "position": position})

    # Assert
    assert "outer" in _read_answer(result)["ids"]
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.FINAL


_SETTLE_TEST = {"loop": "settle", "index": 0}


@pytest.mark.parametrize(
    "operations",
    [
        pytest.param(
            [{"op": "update_node", "test": _SETTLE_TEST, "set": {"value": "final"}}], id="update"
        ),
        pytest.param(
            [
                {"op": "remove_node", "test": _SETTLE_TEST},
                {
                    "op": "add_node",
                    "node": _build_test_node(value="final"),
                    "position": {"after": "tag"},
                },
            ],
            id="add",
        ),
        pytest.param(
            [
                {"op": "remove_node", "id": "settle"},
                {
                    "op": "add_node",
                    "node": _build_loop_node(
                        id="settle-again",
                        body=[
                            {
                                "kind": "step",
                                "step": "workflow.load",
                                "id": "load-again",
                                "input": {"$var": "base"},
                            },
                            {
                                "kind": "step",
                                "step": "testing.get_stage",
                                "id": "tag-again",
                                "keywords": {"generator": "gas"},
                            },
                            _build_test_node(value="final"),
                        ],
                    ),
                    "position": {"after": "stage"},
                },
            ],
            id="add-with-its-loop",
        ),
    ],
)
def test_the_value_of_a_test_is_read_by_the_type_that_its_loop_carries(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_stages())

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    _read_answer(result)
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [loop] = [step for step in graph.steps if isinstance(step, LoopStep)]
    assert [check.value for check in loop.finish_checks] == [Stage.FINAL]


@pytest.mark.parametrize("count", [0, 2])
def test_an_added_loop_holds_one_test_by_the_end_of_the_edit(
    call_tool: CallTool, count: int
) -> None:
    # Arrange
    stored = _store(_build_costs())
    test = _build_test_node(value={"$loop_input": {}})
    body = [_build_cost_node(id="cut"), *([test] * count)]
    add = {
        "op": "add_node",
        "node": _build_loop_node(id="top-up", body=body),
        "position": {"before": "save"},
    }
    settle = (
        {"op": "remove_node", "test": {"loop": "top-up", "index": 0}}
        if count
        else {"op": "add_node", "node": test, "position": {"after": "cut"}}
    )

    # Act
    refused = _edit(call_tool, stored, add)

    # Assert
    assert _read_refusal(refused).startswith("the workflow would be refused at step 'top-up': ")
    answer = _read_answer(_edit(call_tool, stored, add, settle))
    assert [node["kind"] for node in _get_body(answer, "top-up")] == ["step", "finished_when"]


def test_a_test_is_replaced_by_removing_the_old_one_and_adding_the_new_one_above_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    new = _build_test_node(value={"$loop_input": {}})

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "test": {"loop": "raise-loop", "index": 0}},
            {"op": "add_node", "node": new, "position": {"before": "solve"}},
        )
    )

    # Assert
    assert [node for node in _get_body(answer) if node["kind"] == "finished_when"] == [new]
    assert answer["ids"] == [{"loop": "raise-loop", "index": 0}]
    assert {str(read["read"]) for read in answer["rewired"]} == {
        str({"test": 0, "field": "condition"}),
        str({"test": 0, "field": "value"}),
    }


def test_a_finished_when_test_refused_at_its_position_names_one_that_the_edit_takes(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    remove = {"op": "remove_node", "test": {"loop": "raise-loop", "index": 0}}
    add = {"op": "add_node", "node": _build_test_node(value={"$loop_input": {}})}

    # Act
    refusal = _read_refusal(_edit(call_tool, stored, remove, add))

    # Assert
    [named] = re.findall(r"name a step of the body, or (\{.*\})", refusal)
    position = json.loads(named.replace("<loop id>", "raise-loop"))
    _read_answer(_edit(call_tool, stored, remove, {**add, "position": position}))


@pytest.mark.parametrize("is_moved", [True, False])
def test_a_test_that_left_the_loop_it_was_added_with_is_in_the_ids(
    call_tool: CallTool, is_moved: bool
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    body = [_build_cost_node(id="cut"), _build_test_node(value={"$loop_input": {}})]
    frame = _build_loop_node(id="top-up", body=body)
    move: list[dict[str, Any]] = [
        {"op": "remove_node", "test": {"loop": "raise-loop", "index": 0}},
        {
            "op": "move_node",
            "test": {"loop": "top-up-2", "index": 0},
            "position": {"after": "solve"},
        },
        {"op": "remove_node", "id": "top-up-2"},
    ]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": frame, "position": {"before": "save"}},
            {"op": "update_node", "id": "top-up", "new_id": "top-up-2"},
            *(move if is_moved else []),
        )
    )

    # Assert
    assert answer["ids"] == ([{"loop": "raise-loop", "index": 0}] if is_moved else ["top-up-2"])


def test_an_input_named_inside_an_added_frame_stays_named_until_the_edit_ends(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_branches(with_otherwise=True))
    then = [
        _build_cost_node(id="first"),
        _build_cost_node(id="second", input=_build_read("first")),
        _build_cost_node(id="third"),
    ]
    add = {"op": "add_node", "node": _build_empty_if(id="choose", then=then)}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {**add, "position": {"before": "save"}},
            {
                "op": "add_node",
                "node": _build_cost_node(id="between"),
                "position": {"after": "first"},
            },
            {
                "op": "add_node",
                "node": _build_cost_node(id="later"),
                "position": {"after": "second"},
            },
        )
    )

    # Assert
    branch = _get_node(answer["form"]["steps"], "choose")["then"]
    assert _get_node(branch, "second")["input"] == _build_read("first")
    assert "input" not in _get_node(branch, "third")


def _list_loop_tests(name: str) -> list[Any]:
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [loop] = [step for step in iterate_graph_steps(graph) if step.step_id == name]
    assert isinstance(loop, LoopStep)
    return list(loop.finish_checks)


@pytest.mark.parametrize("is_added", [True, False], ids=["add", "update"])
def test_a_whole_number_set_as_a_stop_value_stays_an_integer(
    call_tool: CallTool, is_added: bool
) -> None:
    # Arrange
    body = LoopBody().set_finished_when(PassNumber() >= 2, value=LoopInput())
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("number", calculate, expression=WIND_MW)
        .add_loop_until("settle", max_passes=3, body=body)
    )
    position = {"start": {"frame": "settle", "branch": "body"}}
    operations: list[dict[str, Any]] = (
        [
            {"op": "remove_node", "test": _SETTLE_TEST},
            {"op": "add_node", "node": _build_test_node(value=1), "position": position},
        ]
        if is_added
        else [{"op": "update_node", "test": _SETTLE_TEST, "set": {"value": 1}}]
    )

    # Act
    _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    [test] = _list_loop_tests("settle")
    assert (type(test.value), test.value) == (int, 1)


def _build_stage_passes() -> Workflow:
    """Each pass of ``outer`` carries a ``Stage``, and ``stages`` lists more of them."""
    outer = (
        LoopBody()
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("again", load, Var("base"))
        .add_step("stages", list_stages)
        .add_step("tag", get_stage, Output("again"), generator="gas")
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_loop_until("outer", max_passes=3, body=outer)
    )


def _build_final_passes(start: dict[str, Any], *, value: JsonValue = "final") -> dict[str, Any]:
    """A for each that names its start, around a loop until and an If that read their loops."""
    settle = _build_loop_node(
        id="settle",
        body=[_build_test_node(condition=_build_is_final({"$loop_input": {}}), value=value)],
    )
    is_final = _build_empty_if(id="is-final", condition=_build_is_final({"$loop_item": {}}))
    return {
        "kind": "for_each",
        "id": "stage-passes",
        "start": start,
        "items": _build_read("stages"),
        "body": [settle, is_final],
    }


@pytest.mark.parametrize("start", [{"$loop_input": {}}, _build_read("tag")], ids=["loop", "step"])
def test_an_added_frame_reads_its_values_by_the_types_of_the_loops_around_them(
    call_tool: CallTool, start: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(_build_stage_passes())
    add = {"op": "add_node", "node": _build_final_passes(start), "position": {"after": "tag"}}

    # Act
    _read_answer(_edit(call_tool, stored, add))

    # Assert
    [test] = _list_loop_tests("settle")
    assert (test.condition.right, test.value) == (Stage.FINAL, Stage.FINAL)
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.FINAL


def test_an_update_inside_a_loop_reads_its_values_by_the_types_of_that_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_stage_passes())
    passes = _build_final_passes({"$loop_input": {}}, value={"$loop_input": {}})
    is_draft = {"$compare": {"left": {"$loop_item": {}}, "operator": "==", "right": "draft"}}

    # Act
    _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "add_node", "node": passes, "position": {"after": "tag"}},
            {
                "op": "update_node",
                "test": _SETTLE_TEST,
                "set": {
                    "condition": {"$not": _build_is_final({"$loop_input": {}})},
                    "value": "draft",
                },
            },
            {"op": "update_node", "id": "is-final", "set": {"condition": is_draft}},
        )
    )

    # Assert
    [test] = _list_loop_tests("settle")
    assert (test.condition.condition.right, test.value) == (Stage.FINAL, Stage.DRAFT)
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.DRAFT


def test_a_value_inside_a_loop_is_read_by_the_type_that_a_removed_node_left_to_the_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stages = Output("stages")
    bodies = [
        LoopBody()
        .add_step(f"{name}-load", load, Var("base"))
        .add_step(f"{name}-tag", get_stage, generator="gas")
        for name in ("first", "second")
    ]
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_step("stages", list_stages, Output("load"))
        .add_for_each("first-passes", items=stages, body=bodies[0], start=Output("stage"))
        .add_for_each("stage-passes", items=stages, body=bodies[1])
    )
    node = _build_empty_if(id="is-final", condition=_build_is_final({"$loop_input": {}}))
    position = {"start": {"frame": "stage-passes", "branch": "body"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "first-passes"},
            {"op": "add_node", "node": node, "position": position},
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "stage-passes")["start"] == _build_read("stage")
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.FINAL


@pytest.mark.parametrize(
    ("operation", "kept"),
    [
        ({"op": "remove_node", "id": "trim"}, {"$loop_input": {}}),
        (
            {
                "op": "add_node",
                "node": _build_cost_node(id="aside"),
                "position": {"after": "trim"},
                "readers": "keep",
            },
            _build_read("trim"),
        ),
    ],
    ids=["removed", "added"],
)
def test_a_node_below_a_test_keeps_its_read_when_the_node_above_the_test_changes(
    call_tool: CallTool, operation: dict[str, Any], kept: dict[str, Any]
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("cut", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .add_step("trim", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=2.0)
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=3.0)
    )
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("settle", max_passes=3, body=body)
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, operation))

    # Assert
    [settle] = [node for node in answer["form"]["steps"] if node["id"] == "settle"]
    assert _get_node(settle["body"], "raise")["input"] == kept
    assert answer["pinned"] == [{"node": "raise", "read": "input", "to": kept}]


def test_a_condition_is_read_by_the_loop_input_that_a_removed_loop_left_to_the_next(
    call_tool: CallTool,
) -> None:
    # Arrange
    inner = [
        LoopBody()
        .add_step(f"{name}-load", load, Var("base"))
        .add_step(f"{name}-tag", get_stage, generator="gas")
        for name in ("first", "second")
    ]
    outer = (
        LoopBody()
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("again", load, Var("base"))
        .add_step("stages", list_stages)
        .add_for_each("first-passes", items=Output("stages"), body=inner[0], start=LoopInput())
        .add_for_each("second-passes", items=Output("stages"), body=inner[1])
        .add_condition("is-final", Var("is_gas"), then=Branch(), otherwise=Branch())
    )
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_loop_until("settle", max_passes=3, body=outer)
    )
    condition = _build_is_final(_build_read("second-passes"))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_removal("first-passes"),
            {"op": "update_node", "id": "is-final", "set": {"condition": condition}},
        )
    )

    # Assert
    second = _get_node(_get_settle_body(answer), "second-passes")
    assert second["start"] == {"$loop_input": {}}
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.FINAL


def _build_loop_with_a_test_between() -> Workflow:
    """``trim`` names the loop's input, past ``cut``, and ``raise`` reads it past the test."""
    body = (
        LoopBody()
        .add_step("cut", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .add_step("trim", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=2.0)
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=3.0)
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("settle", max_passes=3, body=body)
    )


def _get_settle_body(answer: dict[str, Any]) -> list[dict[str, Any]]:
    [settle] = [node for node in answer["form"]["steps"] if node["id"] == "settle"]
    return cast("list[dict[str, Any]]", settle["body"])


@pytest.mark.parametrize("readers", ["follow", "keep"])
def test_a_node_that_moves_past_a_test_alone_keeps_its_place_in_the_chain(
    call_tool: CallTool, readers: str
) -> None:
    # Arrange
    stored = _store(_build_loop_with_a_test_between())
    move = {**_build_move("trim", before="raise"), "readers": readers}

    # Act
    answer = _read_answer(_edit(call_tool, stored, move))

    # Assert
    body = _get_settle_body(answer)
    assert [node["kind"] for node in body] == ["step", "finished_when", "step", "step"]
    assert "input" not in _get_node(body, "raise")
    assert (answer["rewired"], answer["pinned"]) == ([], [])


def test_a_node_that_moved_past_a_test_still_hands_on_its_input_when_it_leaves(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_loop_with_a_test_between())

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, _build_move("trim", before="raise"), _build_removal("trim"))
    )

    # Assert
    loop_input: dict[str, Any] = {"$loop_input": {}}
    assert _get_node(_get_settle_body(answer), "raise")["input"] == loop_input
    assert answer["pinned"] == [{"node": "raise", "read": "input", "to": loop_input}]


def _build_loop_of(*nodes: str) -> Workflow:
    """The loop ``settle`` holds the nodes in order, with its test at ``"test"``. ``gone``
    names the loop's input and ``x`` names ``w``; every other node reads by position."""
    named: dict[str, list[object]] = {"gone": [LoopInput()], "x": [Output("w")]}
    body = LoopBody()
    for node in nodes:
        if node == "test":
            body = body.set_finished_when(PassNumber() >= 2, value=LoopInput())
            continue
        read = named.get(node, [])
        body = body.add_step(node, set_marginal_cost, *read, generator="gas", cost_per_mwh=1.0)
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("settle", max_passes=3, body=body)
    )


@pytest.mark.parametrize(
    ("nodes", "removed", "moved", "reader", "expected"),
    [
        pytest.param(
            ["cut", "shift", "test", "gone", "below"],
            "gone",
            "shift",
            "below",
            {"$loop_input": {}},
            id="the-bridge-below",
        ),
        pytest.param(
            ["cut", "gone", "shift", "test", "below"],
            "gone",
            "shift",
            "shift",
            {"$loop_input": {}},
            id="the-bridge-of-the-moved-node",
        ),
        pytest.param(
            ["w", "v", "x", "a", "test", "b"],
            "x",
            "a",
            "a",
            _build_read("w"),
            id="the-bridge-of-the-moved-node-to-a-node",
        ),
    ],
)
@pytest.mark.parametrize("readers", ["follow", "keep"])
def test_a_node_that_moves_past_a_test_alone_leaves_what_a_removal_left(
    call_tool: CallTool,
    nodes: list[str],
    removed: str,
    moved: str,
    reader: str,
    expected: dict[str, Any],
    readers: str,
) -> None:
    # Arrange
    stored = _store(_build_loop_of(*nodes))
    move = {**_build_move(moved, before=nodes[-1]), "readers": readers}

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_removal(removed), move))

    # Assert
    assert _get_node(_get_settle_body(answer), reader)["input"] == expected
    assert {"node": reader, "read": "input", "to": expected} in answer["pinned"]


def _build_two_loops() -> Workflow:
    """Both loops stop with what their own pass received, at their own limit of passes."""
    first = LoopBody().set_finished_when(PassNumber() >= 2, value=LoopInput())
    second = (
        LoopBody()
        .add_step("cut", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .set_finished_when(PassNumber() >= 3, value=Output("cut"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("first", max_passes=3, body=first)
        .add_loop_until("second", max_passes=3, body=second)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_moved_test(loop_id: str, to: str) -> dict[str, Any]:
    position = {"start": {"frame": to, "branch": "body"}}
    return {"op": "move_node", "test": {"loop": loop_id, "index": 0}, "position": position}


def _build_added_test(loop_id: str) -> dict[str, Any]:
    """The test that ``first`` holds."""
    return {
        "op": "add_node",
        "node": _build_test_node(value={"$loop_input": {}}),
        "position": {"start": {"frame": loop_id, "branch": "body"}},
    }


def _build_test_reads(node: str, was: str) -> list[dict[str, Any]]:
    """What is reported of the test of ``first`` once ``node`` holds it."""
    return [
        {
            "node": node,
            "read": {"test": 0, "field": field},
            "was": {marker: {}, "loop": was},
            "now": {marker: {}, "loop": node},
        }
        for field, marker in (("condition", "$pass_number"), ("value", "$loop_input"))
    ]


_REMOVE_SECOND_TEST = {"op": "remove_node", "test": {"loop": "second", "index": 0}}


@pytest.mark.parametrize(
    ("operations", "expected"),
    [
        pytest.param(
            [
                {
                    "op": "add_node",
                    "node": _build_loop_node(id="new", body=[]),
                    "position": {"after": "first"},
                },
                _build_moved_test("first", "new"),
                _build_added_test("first"),
            ],
            _build_test_reads("new", "first"),
            id="to-an-added-loop-and-replaced",
        ),
        pytest.param(
            [
                _REMOVE_SECOND_TEST,
                _build_moved_test("first", "second"),
                _build_added_test("first"),
            ],
            [
                {
                    "node": "second",
                    "read": {"test": 0, "field": "value"},
                    "was": _build_read("cut"),
                    "now": {"$loop_input": {}, "loop": "second"},
                },
                *_build_test_reads("second", "first"),
            ],
            id="to-a-loop-that-stood",
        ),
        pytest.param(
            [
                {
                    "op": "update_node",
                    "test": {"loop": "second", "index": 0},
                    "set": {"value": {"$loop_input": {}}},
                },
            ],
            [
                {
                    "node": "second",
                    "read": {"test": 0, "field": "value"},
                    "was": _build_read("cut"),
                    "now": {"$loop_input": {}},
                },
            ],
            id="updated-where-it-stands",
        ),
        pytest.param(
            [
                _REMOVE_SECOND_TEST,
                _build_moved_test("first", "second"),
                _build_added_test("first"),
                {"op": "update_node", "id": "first", "new_id": "renamed"},
            ],
            _build_test_reads("second", "renamed"),
            id="from-a-loop-renamed-after",
        ),
        pytest.param(
            [
                {"op": "update_node", "id": "first", "new_id": "renamed"},
                _REMOVE_SECOND_TEST,
                _build_moved_test("renamed", "second"),
                _build_added_test("renamed"),
            ],
            _build_test_reads("second", "renamed"),
            id="from-a-loop-renamed-before",
        ),
        pytest.param(
            [
                _REMOVE_SECOND_TEST,
                _build_moved_test("first", "second"),
                {"op": "remove_node", "id": "first"},
            ],
            _build_test_reads("second", "first"),
            id="from-a-loop-removed-after",
        ),
    ],
)
def test_a_test_moved_to_another_loop_reports_the_pass_it_now_reads(
    call_tool: CallTool, operations: list[dict[str, Any]], expected: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_two_loops())

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    of_tests = [read for read in answer["rewired"] if isinstance(read["read"], dict)]
    assert [read for read in expected if read not in of_tests] == []
    assert len(of_tests) == len({json.dumps(read) for read in of_tests})


def test_two_changes_of_one_read_of_a_test_name_the_loops_they_read(call_tool: CallTool) -> None:
    # Arrange
    second = (
        LoopBody()
        .add_step("cut", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .set_finished_when(PassNumber() >= 3, value=LoopInput())
    )
    first = LoopBody().set_finished_when(PassNumber() >= 2, value=LoopInput())
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("first", max_passes=3, body=first)
        .add_loop_until("second", max_passes=3, body=second)
        .add_step("save", save, as_new_version_of=Var("base"))
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _REMOVE_SECOND_TEST,
            {
                "op": "move_node",
                "test": {"loop": "first", "index": 0},
                "position": {"after": "cut"},
            },
            {
                "op": "update_node",
                "test": {"loop": "second", "index": 0},
                "set": {"value": _build_read("cut")},
            },
            {"op": "remove_node", "id": "first"},
        )
    )

    # Assert
    of_value = [
        (read["was"], read["now"])
        for read in answer["rewired"]
        if read["read"] == {"test": 0, "field": "value"}
    ]
    assert sorted(of_value, key=json.dumps) == [
        ({"$loop_input": {}, "loop": "first"}, _build_read("cut")),
        ({"$loop_input": {}, "loop": "second"}, _build_read("cut")),
    ]


def test_a_test_that_moves_with_the_step_it_reads_before_reports_the_loop_it_now_reads(
    call_tool: CallTool,
) -> None:
    # Arrange
    measure = Output("measure")
    source = (
        LoopBody()
        .add_step("measure", calculate, LoopInput(), expression=WIND_MW)
        .set_finished_when(measure < Previous(measure), value=LoopInput())
        .add_step("cut", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    target = (
        LoopBody()
        .add_step("trim", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=2.0)
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
    )
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("source", max_passes=3, body=source)
        .add_loop_until("target", max_passes=3, body=target)
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {
                **_build_move("measure", start={"frame": "target", "branch": "body"}),
                "readers": "keep",
            },
            {
                "op": "move_node",
                "test": {"loop": "source", "index": 0},
                "position": {"end": {"frame": "target", "branch": "body"}},
            },
            _build_moved_test("target", "source"),
        )
    )

    # Assert
    previous = {"$previous": _build_read("measure")}
    assert {
        "node": "target",
        "read": {"test": 0, "field": "condition"},
        "was": previous | {"loop": "source"},
        "now": previous | {"loop": "target"},
    } in answer["rewired"]


def test_a_test_moved_away_and_back_reports_nothing(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_two_loops())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_moved_test("first", "second"),
            _build_moved_test("second", "first"),
        )
    )

    # Assert
    assert answer["rewired"] == []


def test_a_test_that_replaces_one_that_reads_the_same_reports_nothing(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_two_loops())
    remove = {"op": "remove_node", "test": {"loop": "first", "index": 0}}

    # Act
    answer = _read_answer(_edit(call_tool, stored, remove, _build_added_test("first")))

    # Assert
    assert answer["rewired"] == []


def test_a_test_can_read_another_value_than_the_one_that_moved_out_of_its_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_two_loops().add_variable("is_done", bool, default=True))
    added = _build_test_node(condition={"$var": "is_done"}, value={"$loop_input": {}})
    position = {"start": {"frame": "first", "branch": "body"}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _REMOVE_SECOND_TEST,
            _build_moved_test("first", "second"),
            {"op": "add_node", "node": added, "position": position},
        )
    )

    # Assert
    assert [read for read in answer["rewired"] if read["node"] == "first"] == [
        {
            "node": "first",
            "read": {"test": 0, "field": "condition"},
            "was": {"$pass_number": {}},
            "now": {"$var": "is_done"},
        }
    ]


def test_a_malformed_value_of_an_added_test_names_its_loop(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    malformed: dict[str, Any] = {"$no_such_marker": {}}
    position = {"end": {"frame": "raise-loop", "branch": "body"}}
    test = {"loop": "raise-loop", "index": 0}

    # Act
    added = _edit(
        call_tool,
        stored,
        {"op": "add_node", "node": _build_test_node(value=malformed), "position": position},
    )
    updated = _edit(
        call_tool, stored, {"op": "update_node", "test": test, "set": {"value": malformed}}
    )

    # Assert
    assert "at step 'raise-loop'" in _read_refusal(added)
    assert _read_refusal(added) == _read_refusal(updated)


def _build_transit(*, reader: str = "step") -> Workflow:
    """``cut`` names ``start`` as its input, past ``aside``, and ``mid`` stands above ``coal``,
    which is what ``reader`` says."""
    workflow = (
        _build_years()
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_step("cut", read_objective, Output("start"), amount=2.0)
        .add_step("mid", read_objective, amount=2.0)
    )
    body = LoopBody().add_step("in-loop", read_objective, amount=1.0)
    if reader == "step":
        workflow.add_step("coal", read_objective, amount=2.0)
    elif reader == "for-each":
        workflow.add_for_each("coal", items=Output("years-of-base"), body=body)
    else:
        body.set_finished_when(PassNumber() >= 2, value=Output("in-loop"))
        workflow.add_loop_until("coal", max_passes=3, body=body)
    return workflow.add_step("last", read_objective, amount=2.0)


def _build_objective_add_reading(read: str, node_id: str, **position: Any) -> dict[str, Any]:
    add = _build_objective_add(node_id, **position)
    return {**add, "node": {**add["node"], "input": _build_read(read)}}


@pytest.mark.parametrize("reader", ["step", "for-each", "loop-until"])
@pytest.mark.parametrize(
    "operations",
    [
        pytest.param(
            [_build_move("cut", after="mid"), _build_move("cut", after="coal")], id="move"
        ),
        pytest.param([_build_move("cut", after="mid"), _build_removal("cut")], id="move-remove"),
        pytest.param(
            [
                _build_objective_add_reading("start", "new", before="coal"),
                _build_move("new", after="last"),
            ],
            id="add-move",
        ),
        pytest.param(
            [
                _build_objective_add_reading("start", "new", before="coal"),
                {"op": "update_node", "id": "coal", "new_id": "coal-2"},
                {"op": "update_node", "id": "mid", "new_id": "mid-2"},
                _build_removal("new"),
            ],
            id="add-rename-remove",
        ),
    ],
)
def test_a_node_that_comes_above_a_reader_and_leaves_again_changes_nothing_there(
    call_tool: CallTool, reader: str, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_transit(reader=reader))

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    rewired = _read_rewired(answer)
    assert not {"coal", "coal-2"} & set(rewired)
    assert not {"coal", "coal-2"} & {pin["node"] for pin in answer["pinned"]}


def test_a_node_that_came_above_a_reader_hands_the_node_below_it_what_the_reader_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_transit())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_objective_add_reading("start", "new", before="coal"),
            _build_removal("new"),
            _build_removal("coal"),
        )
    )

    # Assert
    assert _read_rewired(answer) == {"last": (_build_read("coal"), _build_read("mid"))}


def _build_rename(node_id: str, new_id: str) -> dict[str, Any]:
    return {"op": "update_node", "id": node_id, "new_id": new_id}


@pytest.mark.parametrize("new_id", ["x", "x-2"], ids=["its-own-id", "a-new-id"])
def test_a_node_that_came_and_left_hands_nothing_to_a_reader_whose_place_changed(
    call_tool: CallTool, new_id: str
) -> None:
    # Arrange
    stored = _store(_build_transit())
    operations = [
        _build_objective_add_reading("start", "x", before="coal"),
        _build_objective_add("y", after="mid"),
        _build_rename("x", new_id),
        _build_removal(new_id),
    ]
    update = {"op": "update_node", "id": "coal", "set": {"input": _build_read("y")}}

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'coal' would read 'y' as its input where it read 'mid', and no operation names "
        "it; update 'coal' in the same edit to name what it reads"
    )
    _read_answer(_edit(call_tool, stored, *operations, update))


def test_a_node_that_came_and_left_hands_nothing_to_a_node_that_the_edit_moved_below_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_transit())
    operations = [
        _build_move("last", before="coal"),
        _build_objective_add_reading("start", "x", before="last"),
        _build_removal("x"),
    ]

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'last' would read 'mid' as its input in place of a node that left, and no "
        "operation says what it reads instead; update 'last' in the same edit"
    )
    again = _build_move("last", after="mid")
    assert "last" in _read_rewired(_read_answer(_edit(call_tool, stored, *operations, again)))


def test_a_node_that_takes_the_freed_id_of_one_that_came_hands_on_what_it_took(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_transit())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_objective_add("x", after="last"),
            _build_rename("x", "other"),
            _build_rename("cut", "x"),
            _build_removal("x"),
        )
    )

    # Assert
    assert _read_rewired(answer)["mid"][1] == _build_read("start")


def _build_nested_pick(*, is_swapped: bool) -> Workflow:
    """``outer`` takes ``other`` from above it, and ``inner`` in it takes ``start``. ``tail``
    reads ``inner``."""
    steps = [
        Branch().add_step("first", read_objective, amount=2.0),
        Branch().add_step("second", read_objective, Output("z"), amount=2.0),
    ]
    then, otherwise = reversed(steps) if is_swapped else steps
    outer = (
        Branch()
        .add_step("p", read_objective, Output("start"), amount=2.0)
        .add_condition("inner", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("tail", read_objective, amount=2.0)
    )
    return (
        Workflow(_NAME)
        .add_variable("is_gas", bool, default=True)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("other", read_objective, 8.0, amount=2.0)
        .add_step("z", read_objective, Output("start"), amount=2.0)
        .add_step("cut", read_objective, Output("other"), amount=2.0)
        .add_condition("outer", Var("is_gas"), then=outer, otherwise=Branch())
        .add_step("last", read_objective, amount=2.0)
    )


@pytest.mark.parametrize("is_swapped", [False, True])
def test_an_if_whose_branches_took_one_thing_from_two_places_hands_on_neither(
    call_tool: CallTool, is_swapped: bool
) -> None:
    # Arrange
    stored = _store(_build_nested_pick(is_swapped=is_swapped))

    release = {"op": "update_node", "id": "second", "clear": [{"field": "input"}]}

    # Act
    result = _edit(
        call_tool,
        stored,
        *(_build_removal(node) for node in ("cut", "p")),
        release,
        *(_build_removal(node) for node in ("z", "inner", "tail", "outer")),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'last' would read 'other' as its input where it read 'outer'"
    )


@pytest.mark.parametrize("is_swapped", [False, True])
def test_an_if_hands_on_what_flowed_into_it_past_a_read_handed_over_in_its_branch(
    call_tool: CallTool, is_swapped: bool
) -> None:
    # Arrange
    stored = _store(_build_nested_pick(is_swapped=is_swapped))

    # Act
    order = ("cut", "p", "second", "z", "inner", "tail", "outer")
    answer = _read_answer(_edit(call_tool, stored, *(_build_removal(node) for node in order)))

    # Assert
    assert _list_ids(answer["form"]["steps"]) == ["start", "other", "last"]
    assert _read_rewired(answer) == {"last": (_build_read("outer"), _build_read("other"))}


@pytest.mark.parametrize("is_swapped", [False, True])
def test_an_if_with_a_branch_that_a_node_came_into_and_left_hands_on_nothing(
    call_tool: CallTool, is_swapped: bool
) -> None:
    # Arrange
    stored = _store(_build_nested_pick(is_swapped=is_swapped))
    emptied = {"frame": "inner", "branch": "then" if is_swapped else "otherwise"}

    # Act
    result = _edit(
        call_tool,
        stored,
        *(_build_removal(node) for node in ("cut", "p", "second")),
        _build_objective_add_reading("start", "x", start=emptied),
        *(_build_removal(node) for node in ("x", "z", "inner", "tail", "outer")),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'last' would read 'other' as its input where it read 'outer'"
    )


def test_a_moved_node_that_the_edit_renames_leaves_the_node_below_what_it_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_transit())

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, _build_move("mid", after="last"), _build_rename("mid", "moved"))
    )

    # Assert
    assert _read_rewired(answer)["coal"] == (_build_read("moved"), _build_read("cut"))


def test_a_rename_reaches_what_a_removed_node_read_for_the_node_that_names_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("first", read_objective, Output("start"), amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_step("second", read_objective, Output("first"), amount=2.0)
        .add_step("last", read_objective, amount=2.0)
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_removal("first"),
            _build_rename("start", "renamed"),
            _build_removal("second"),
        )
    )

    # Assert
    assert _read_rewired(answer)["last"] == (_build_read("second"), _build_read("renamed"))


def test_a_read_that_readers_keep_pinned_follows_a_rename(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_transit())
    add = {**_build_objective_add("new", before="coal"), "readers": "keep"}

    # Act
    answer = _read_answer(_edit(call_tool, stored, add, _build_rename("mid", "renamed")))

    # Assert
    assert answer["pinned"] == [{"node": "coal", "read": "input", "to": _build_read("renamed")}]


_CHANGE_STEPS = """\
from tz_ps_workflow import Recovery, step
from tz_ps_workflow.steps import Add


@step(name="changes.add_amount", version=1, recovery=Recovery.RECOMPUTE)
def add_amount(change: float | Add, amount: float = 1.0) -> float:
    return amount
"""


@pytest.fixture()
def change_steps(install_step_package: InstallStepPackage) -> Any:
    install_step_package(
        "change-steps", {"change_steps": _CHANGE_STEPS}, {"changes": "change_steps"}
    )
    return importlib.import_module("change_steps")


@pytest.mark.parametrize("is_reused", [False, True])
@pytest.mark.parametrize("is_removed_first", [True, False])
def test_a_rename_reaches_a_read_inside_a_value_that_a_removed_node_left(
    call_tool: CallTool, change_steps: Any, is_removed_first: bool, is_reused: bool
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_step("source", change_steps.add_amount, 1.0)
        .add_step("middle", change_steps.add_amount)
        .add_step("cut", change_steps.add_amount, Add(Output("source")))
        .add_step("reader", change_steps.add_amount)
    )
    stored = _store(workflow)
    operations = [
        _build_removal("cut"),
        {"op": "update_node", "id": "source", "new_id": "renamed"},
    ]
    if not is_removed_first:
        operations.reverse()
    if is_reused:
        node = {"kind": "step", "step": "changes.add_amount", "id": "source", "input": 5}
        operations.append({"op": "add_node", "node": node, "position": {"start": "workflow"}})

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    change = {"$add": _build_read("renamed")}
    assert _get_node(answer["form"]["steps"], "reader")["input"] == change
    assert answer["pinned"] == [{"node": "reader", "read": "input", "to": change}]
    assert _read_rewired(answer)["reader"] == (_build_read("cut"), _build_read("renamed"))


def _build_handed_branch() -> Workflow:
    """``cut``, inside a branch of the If, names ``load`` as its input, past ``aside``."""
    then = (
        Branch()
        .add_step("cut", set_marginal_cost, Output("load"), generator="gas", cost_per_mwh=1.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
    )
    otherwise = Branch().add_step(
        "raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("late", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


_ADD_ABOVE_PICK = {
    "op": "add_node",
    "node": _build_cost_node(id="scale"),
    "position": {"before": "pick"},
}


@pytest.mark.parametrize(
    "operations",
    [
        *_list_orders(_build_removal("cut"), _ADD_ABOVE_PICK),
        *_list_orders(_build_removal("cut"), {**_ADD_ABOVE_PICK, "readers": "keep"}),
        *_list_orders(
            _build_removal("cut"),
            {"op": "duplicate_node", "id": "load", "position": {"before": "pick"}},
        ),
        *_list_orders(_build_removal("cut"), _build_move("pick", after="late")),
    ],
)
def test_a_change_above_an_if_leaves_what_a_node_inside_its_branch_handed_over(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_handed_branch())

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    pick = _get_node(answer["form"]["steps"], "pick")
    assert _get_node(pick["then"], "raise-gas")["input"] == _build_read("load")
    assert {"node": "raise-gas", "read": "input", "to": _build_read("load")} in answer["pinned"]


def test_readers_keep_lets_a_loop_read_the_node_that_it_must_keep(call_tool: CallTool) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("raise", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("x", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .add_step("aside", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("cut", set_marginal_cost, Output("x"), generator="gas", cost_per_mwh=1.0)
        .add_loop_until("raise-loop", max_passes=5, body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    move = {**_build_move("x", before="raise-loop"), "readers": "keep"}

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_removal("cut"), move))

    # Assert
    assert _read_rewired(answer)["raise-loop"] == (_build_read("cut"), _build_read("x"))
    assert "raise-loop" not in {pin["node"] for pin in answer["pinned"]}


def test_readers_keep_lets_a_loop_s_body_pass_on_the_node_that_it_must_keep(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("x", read_objective, amount=1.0)
        .add_step("aside", read_objective, amount=1.0)
        .add_step("cut", read_objective, Output("x"), amount=1.0)
    )
    workflow = (
        _build_years()
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_for_each("add-up", items=Output("years-of-base"), body=body)
    )
    stored = _store(workflow)
    end = {"frame": "add-up", "branch": "body"}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_removal("cut"),
            {**_build_move("x", end=end), "readers": "keep"},
        )
    )

    # Assert
    assert _read_rewired(answer)["add-up"] == (_build_read("cut"), _build_read("x"))


@pytest.mark.parametrize("place", ["loop", "function"])
def test_a_copy_put_where_its_read_means_another_value_is_refused_until_the_edit_names_it(
    call_tool: CallTool, place: str
) -> None:
    # Arrange
    if place == "loop":
        workflow = (
            _build_years()
            .add_step("objective", read_objective, 9.0, amount=2.0)
            .add_for_each(
                "a",
                items=Output("years-of-base"),
                body=LoopBody().add_step("first", read_objective, amount=1.0),
            )
            .add_for_each(
                "b",
                items=Output("years-of-base"),
                body=LoopBody().add_step("work", read_objective, amount=1.0),
            )
        )
        node, end, work = "first", {"frame": "b", "branch": "body"}, "work"
    else:
        twice = [
            FunctionBody()
            .add_parameter("net", Network)
            .add_step(step_id, set_marginal_cost, generator="gas", cost_per_mwh=1.0)
            .set_result(Output(step_id))
            for step_id in ("first", "work")
        ]
        workflow = (
            _build_costs()
            .add_function("a", twice[0])
            .add_function("b", twice[1])
            .add_step("again", load, Var("base"))
            .add_call("call-a", "a")
            .add_call("call-b", "b")
        )
        node, end, work = "first", {"function": "b"}, "work"
    stored = _store(workflow)
    copy = {"op": "duplicate_node", "id": node, "position": {"end": end}}
    update = {"op": "update_node", "id": "first-2", "set": {"input": _build_read(work)}}

    # Act
    refused = _edit(call_tool, stored, copy)
    renamed = _edit(call_tool, stored, copy, _build_rename("first-2", "the-copy"))
    beside = _edit(call_tool, stored, copy, update)

    # Assert
    assert refused.is_error
    assert (
        _read_text(refused)
        .removeprefix("Error executing tool edit_workflow: ")
        .startswith(
            "the node 'first-2' would read 'work' as its input where the node that it copies "
            "reads what this place cannot give, and no operation says what it reads instead; "
            "update 'first-2' in the same edit to name what it reads"
        )
    )
    assert "'the-copy' would read 'work' as its input where the node that it copies" in _read_text(
        renamed
    )
    assert "first-2" in str(_read_answer(beside)["form"])


@pytest.mark.parametrize("is_moved_after", [False, True])
def test_a_copy_that_moves_on_from_where_its_read_means_another_value_is_still_refused(
    call_tool: CallTool, is_moved_after: bool
) -> None:
    # Arrange
    settle = (
        LoopBody()
        .add_step("a", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
    )
    other = (
        LoopBody()
        .add_step("p", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("q", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
    )
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("settle", max_passes=3, body=settle)
        .add_loop_until("other", max_passes=3, body=other)
    )
    after_p = {"after": "p"}
    operations = (
        [
            {
                "op": "duplicate_node",
                "id": "a",
                "position": {"start": {"frame": "other", "branch": "body"}},
            },
            _build_move("a-2", **after_p),
        ]
        if is_moved_after
        else [{"op": "duplicate_node", "id": "a", "position": after_p}]
    )

    # Act
    refusal = _read_refusal(_edit(call_tool, stored, *operations))

    # Assert
    assert refusal.startswith(
        "the node 'a-2' would read 'p' as its input where the node that it copies reads what "
        "this place cannot give"
    )


def _build_gap_chain() -> Workflow:
    """``n2`` names ``start`` as its input, past ``s0`` and ``n1``."""
    return (
        Workflow(_NAME)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("s0", read_objective, amount=2.0)
        .add_step("n1", read_objective, amount=2.0)
        .add_step("n2", read_objective, Output("start"), amount=2.0)
        .add_step("n3", read_objective, amount=2.0)
        .add_step("n4", read_objective, amount=2.0)
        .add_step("n5", read_objective, amount=2.0)
    )


@pytest.mark.parametrize(
    "operations",
    [
        pytest.param([_build_objective_add("x", before="n3"), _build_removal("x")], id="remove"),
        pytest.param(
            [_build_objective_add("x", before="n3"), _build_move("x", after="n5")], id="move"
        ),
        pytest.param(
            [_build_move("n5", before="n3"), _build_move("n5", after="n4")], id="existing-step"
        ),
        pytest.param(
            [
                _build_objective_add("x", before="n3"),
                _build_rename("x", "x-2"),
                _build_rename("n3", "n3-2"),
                _build_removal("x-2"),
            ],
            id="renames",
        ),
        pytest.param(
            [_build_objective_add("x", before="n3"), _build_removal("n3"), _build_removal("x")],
            id="reader-leaves-first",
        ),
        pytest.param(
            [
                _build_objective_add("x", before="n3"),
                _build_objective_add("y", before="n3"),
                _build_removal("x"),
                _build_removal("y"),
            ],
            id="two-nodes",
        ),
        pytest.param(
            [
                _build_objective_add("x", before="n3"),
                _build_move("x", before="n3"),
                _build_removal("x"),
            ],
            id="stated-again",
        ),
    ],
)
def test_a_node_that_came_and_left_does_not_lose_what_a_removal_left_the_reader(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_gap_chain())

    # Act
    result = _edit(call_tool, stored, _build_removal("n2"), *operations)

    # Assert
    refusal = _read_refusal(result)
    found = re.match(r"the node '([^']+)' would read 'n1' as its input ", refusal)
    assert found is not None, refusal
    update = {"op": "update_node", "id": found[1], "set": {"input": _build_read("start")}}
    answer = _read_answer(_edit(call_tool, stored, _build_removal("n2"), *operations, update))
    assert _get_node(answer["form"]["steps"], found[1])["input"] == _build_read("start")


def test_a_node_that_came_and_left_does_not_fill_the_gap_below_a_node_with_no_input(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "aside", "mid", "coal"))

    # Act
    result = _edit(
        call_tool,
        stored,
        _build_removal("aside"),
        _build_objective_add("x", before="mid"),
        _build_removal("x"),
    )

    # Assert
    assert _read_refusal(result).startswith("the node 'mid' would read 'gas' as its input ")


def test_a_read_that_a_move_left_holds_while_the_old_one_stands_above_for_a_while(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    stored = _store(_build_chain(other_input_steps, "gas", "mid", "coal", "oil"))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_move("mid", before="gas"),
            _build_move("gas", after="coal"),
            _build_move("mid", after="gas"),
        )
    )

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps) == ["coal", "gas", "mid", "oil"]
    assert _get_node(steps, "coal")["input"] == _get_node(steps, "gas")["input"] == 9.0


def test_an_if_hands_on_that_a_node_above_it_covered_what_one_branch_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    then = Branch().add_step("first", read_objective, amount=2.0)
    otherwise = Branch().add_step("second", read_objective, Output("start"), amount=2.0)
    stored = _store(
        _build_gap_chain()
        .add_variable("is_gas", bool, default=True)
        .add_step("cut", read_objective, Output("start"), amount=2.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
        .add_step("last", read_objective, amount=2.0)
    )

    # Act
    result = _edit(
        call_tool,
        stored,
        _build_removal("cut"),
        {"op": "update_node", "id": "second", "clear": [{"field": "input"}]},
        _build_objective_add("x", before="pick"),
        _build_removal("pick"),
        _build_removal("x"),
    )

    # Assert
    assert _read_refusal(result).startswith("the node 'last' would read 'n5' as its input ")


def test_a_node_that_readers_keep_put_above_its_loop_hands_nothing_on_when_it_leaves(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = LoopBody().add_step("in-loop", read_objective, amount=1.0)
    body.set_finished_when(PassNumber() >= 2, value=Output("in-loop"))
    stored = _store(
        Workflow(_NAME)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("x", read_objective, amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_step("cut", read_objective, Output("x"), amount=2.0)
        .add_loop_until("passes", max_passes=3, body=body)
    )
    move = {**_build_move("x", before="passes"), "readers": "keep"}

    # Act
    result = _edit(call_tool, stored, _build_removal("cut"), move, _build_removal("x"))

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'passes' would read 'aside' as its start where it read 'cut'"
    )


def test_a_node_that_came_with_its_own_input_does_not_hide_what_a_removal_left(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_gap_chain())

    # Act
    result = _edit(
        call_tool,
        stored,
        _build_objective_add_reading("n1", "x", after="n2"),
        _build_removal("n2"),
        _build_removal("x"),
    )

    # Assert
    assert _read_refusal(result).startswith("the node 'n3' would read 'n1' as its input ")


@pytest.mark.parametrize("order", [("cut", "aside"), ("aside", "cut")], ids="-".join)
@pytest.mark.parametrize("readers", ["follow", "keep"])
def test_a_read_handed_over_in_a_branch_stays_when_its_place_gives_the_same_for_a_while(
    call_tool: CallTool, order: tuple[str, str], readers: str
) -> None:
    # Arrange
    then = (
        Branch()
        .add_step("cut", read_objective, Output("start"), amount=2.0)
        .add_step("reader", read_objective, amount=2.0)
    )
    otherwise = Branch().add_step("other", read_objective, amount=2.0)
    stored = _store(
        Workflow(_NAME)
        .add_variable("is_gas", bool, default=True)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            *(_build_removal(node) for node in order),
            _build_objective_add("scale", before="pick", readers=readers),
        )
    )

    # Assert
    assert _read_rewired(answer)["reader"] == (_build_read("cut"), _build_read("start"))
    read_by_other = _build_read("scale" if readers == "follow" else "start")
    assert _read_rewired(answer)["other"] == (_build_read("aside"), read_by_other)


def test_a_first_step_of_a_branch_moved_to_above_its_if_is_still_read_there(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_handed_branch())

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_move("cut", before="pick")))

    # Assert
    assert "raise-gas" not in _read_rewired(answer)
    assert answer["pinned"] == []


def test_a_step_that_came_into_a_loop_hands_nothing_on_when_it_leaves_a_copy_of_the_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_transit(reader="for-each"))
    operations: list[dict[str, Any]] = [
        _build_objective_add("x", before="in-loop"),
        {"op": "update_node", "id": "x", "set": {"input": 5.0}},
        {"op": "duplicate_node", "id": "coal"},
    ]

    # Act
    result = _edit(call_tool, stored, *operations, _build_removal("x-2"))

    # Assert
    assert _read_refusal(result).startswith("the node 'in-loop-2' would read the input of a pass")


def test_an_emptied_branch_whose_place_gives_what_its_node_read_needs_no_input(
    call_tool: CallTool,
) -> None:
    # Arrange
    then = Branch().add_step("cut", read_objective, Output("start"), amount=2.0)
    otherwise = Branch().add_step("other", read_objective, amount=2.0)
    stored = _store(
        Workflow(_NAME)
        .add_variable("is_gas", bool, default=True)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("aside", read_objective, amount=2.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_removal("cut"), _build_removal("aside")))

    # Assert
    assert _read_rewired(answer)["pick"] == (_build_read("cut"), _build_read("start"))


def _build_pick_in_a_loop() -> Workflow:
    """``head`` and ``cut``, in the If ``pick`` of the loop ``a``, name that loop's input."""
    then = (
        Branch()
        .add_step("head", read_objective, LoopInput(), amount=2.0)
        .add_step("cut", read_objective, LoopInput(), amount=2.0)
        .add_step("reader", read_objective, amount=2.0)
    )
    in_a = (
        LoopBody()
        .add_step("work-a", read_objective, amount=1.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=Branch())
        .add_step("end-a", read_objective, amount=1.0)
    )
    in_b = LoopBody().add_step("work-b", read_objective, amount=1.0)
    return (
        _build_years()
        .add_variable("is_gas", bool, default=True)
        .add_step("objective", read_objective, 9.0, amount=2.0)
        .add_for_each("a", items=Output("years-of-base"), body=in_a)
        .add_for_each("b", items=Output("years-of-base"), body=in_b)
    )


def _build_pick_in_a_function() -> Workflow:
    """``head`` and ``cut``, in the If ``pick`` of the function ``a``, name its ``net``."""
    cost: dict[str, Any] = {"generator": "gas", "cost_per_mwh": 1.0}
    then = (
        Branch()
        .add_step("head", set_marginal_cost, Var("net"), **cost)
        .add_step("cut", set_marginal_cost, Var("net"), **cost)
        .add_step("reader", set_marginal_cost, **cost)
    )
    in_a = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("is_gas", bool, default=True)
        .add_step("work-a", set_marginal_cost, **cost)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=Branch())
        .add_step("end-a", set_marginal_cost, **cost)
        .set_result(Output("end-a"))
    )
    in_b = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("is_gas", bool, default=True)
        .add_step("work-b", set_marginal_cost, **cost)
        .add_step("end-b", set_marginal_cost, **cost)
        .set_result(Output("end-b"))
    )
    return (
        _build_costs()
        .add_function("a", in_a)
        .add_function("b", in_b)
        .add_step("again", load, Var("base"))
        .add_call("call-a", "a")
        .add_call("call-b", "b")
    )


@pytest.mark.parametrize("op", ["move_node", "duplicate_node"])
@pytest.mark.parametrize("place", ["loop", "function"])
def test_an_if_that_takes_a_handed_read_to_where_it_means_another_value_is_refused(
    call_tool: CallTool, place: str, op: str
) -> None:
    # Arrange
    stored = _store(_build_pick_in_a_loop() if place == "loop" else _build_pick_in_a_function())
    reader = "reader" if op == "move_node" else "reader-2"
    operations = [
        _build_removal("cut"),
        {"op": op, "id": "pick", "position": {"after": "work-b"}},
    ]
    update = {"op": "update_node", "id": reader, "set": {"input": _build_read("work-b")}}

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    assert _read_refusal(result).startswith(f"the node {reader!r} would read 'head")
    _read_answer(_edit(call_tool, stored, *operations, update))


@pytest.mark.parametrize("place", ["loop", "function"])
def test_an_if_moved_within_its_loop_or_function_keeps_a_handed_read(
    call_tool: CallTool, place: str
) -> None:
    # Arrange
    is_loop = place == "loop"
    stored = _store(_build_pick_in_a_loop() if is_loop else _build_pick_in_a_function())

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, _build_removal("cut"), _build_move("pick", before="work-a"))
    )

    # Assert
    handed: dict[str, Any] = {"$loop_input": {}} if is_loop else {"$param": "net"}
    assert _read_rewired(answer)["reader"] == (_build_read("cut"), handed)


def test_a_copy_of_a_step_that_reads_nothing_needs_an_input_where_its_place_gives_one(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    add_amount = other_input_steps.add_amount
    stored = _store(
        Workflow(_NAME).add_step("a", add_amount, amount=2.0).add_step("b", add_amount, amount=3.0)
    )
    copy = {"op": "duplicate_node", "id": "a"}
    update = {"op": "update_node", "id": "a-2", "set": {"input": None}}

    # Act
    result = _edit(call_tool, stored, copy)

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith("the node 'a-2' would read 'a' as its input ")
    assert "update 'a-2' in the same edit to name what it reads" in refusal
    answer = _read_answer(_edit(call_tool, stored, copy, update))
    assert _get_node(answer["form"]["steps"], "a-2")["input"] is None


def test_a_copy_of_a_step_that_reads_nothing_goes_first_with_no_input(
    call_tool: CallTool, other_input_steps: Any
) -> None:
    # Arrange
    add_amount = other_input_steps.add_amount
    stored = _store(Workflow(_NAME).add_step("a", add_amount, amount=2.0))
    copy = {"op": "duplicate_node", "id": "a", "position": {"before": "a"}}

    # Act
    answer = _read_answer(_edit(call_tool, stored, copy))

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps) == ["a-2", "a"]
    assert "input" not in _get_node(steps, "a-2")


@pytest.mark.parametrize("is_removed_first", [True, False])
def test_a_condition_is_read_by_the_type_that_a_removed_loop_left_to_the_next(
    call_tool: CallTool, is_removed_first: bool
) -> None:
    # Arrange
    years = Output("years")
    bodies = [
        LoopBody()
        .add_step(f"{name}-load", load, Var("base"))
        .add_step(f"{name}-tag", get_stage, generator="gas")
        for name in ("first", "second")
    ]
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_step("years", list_years, Output("load"))
        .add_for_each("first-passes", items=years, body=bodies[0], start=Output("stage"))
        .add_for_each("second-passes", items=years, body=bodies[1])
        .add_condition("is-final", Var("is_gas"), then=Branch(), otherwise=Branch())
    )
    compared = {"left": _build_read("second-passes"), "operator": "==", "right": "final"}
    operations = [
        _build_removal("first-passes"),
        {"op": "update_node", "id": "is-final", "set": {"condition": {"$compare": compared}}},
    ]

    # Act
    result = _edit(call_tool, stored, *(operations if is_removed_first else reversed(operations)))

    # Assert
    _read_answer(result)
    graph = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph
    [is_final] = [step for step in iterate_graph_steps(graph) if step.step_id == "is-final"]
    assert isinstance(is_final, ConditionStep)
    assert isinstance(is_final.condition, Comparison)
    assert is_final.condition.right is Stage.FINAL


def test_a_pinned_value_inside_a_function_names_its_parameter(
    call_tool: CallTool, change_steps: Any
) -> None:
    # Arrange
    add_up = (
        FunctionBody()
        .add_parameter("amount", float)
        .add_step("first", change_steps.add_amount, 1.0)
        .add_step("cut", change_steps.add_amount, Add(Var("amount")))
        .add_step("reader", change_steps.add_amount)
        .set_result(Output("reader"))
    )
    stored = _store(
        Workflow(_NAME).add_function("add-up", add_up).add_call("added", "add-up", amount=2.0)
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_removal("cut")))

    # Assert
    change = {"$add": {"$param": "amount"}}
    assert answer["pinned"] == [{"node": "reader", "read": "input", "to": change}]
    assert change == answer["form"]["functions"][0]["steps"][1]["input"]


def _build_lifted_branch() -> Workflow:
    """``t1``, the first node of a branch, names ``start`` as its input, past ``mid``."""
    then = (
        Branch()
        .add_step("t1", read_objective, Output("start"), amount=2.0)
        .add_step("t2", read_objective, amount=2.0)
        .add_step("t3", read_objective, amount=2.0)
    )
    otherwise = Branch().add_step("o", read_objective, amount=2.0)
    return (
        Workflow(_NAME)
        .add_variable("is_gas", bool, default=True)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("mid", read_objective, amount=2.0)
        .add_condition("pick", Var("is_gas"), then=then, otherwise=otherwise)
    )


@pytest.mark.parametrize(
    ("operation", "reader", "read", "above"),
    [
        pytest.param(_build_objective_add("x", before="pick"), "t2", None, "x", id="add"),
        pytest.param(
            _build_objective_add("x", before="pick", readers="keep"),
            "t2",
            _build_read("t1"),
            "x",
            id="add-keep",
        ),
        pytest.param(_build_removal("t2"), "t3", None, "t1", id="remove-reader"),
        pytest.param(
            {"op": "duplicate_node", "id": "t2"},
            "t2-2",
            _build_read("t1"),
            "t1",
            id="copy-reader",
        ),
    ],
)
def test_a_node_moved_to_just_above_its_if_is_what_the_next_operation_finds_there(
    call_tool: CallTool,
    operation: dict[str, Any],
    reader: str,
    read: dict[str, Any] | None,
    above: str,
) -> None:
    # Arrange
    stored = _store(_build_lifted_branch())

    # Act
    answer = _read_answer(_edit(call_tool, stored, _build_move("t1", before="pick"), operation))

    # Assert
    steps = answer["form"]["steps"]
    assert _list_ids(steps)[-2:] == [above, "pick"]
    node = _get_node(_get_node(steps, "pick")["then"], reader)
    assert node.get("input") == read


def test_a_read_kept_after_its_node_stands_above_it_again_is_that_node(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(
        Workflow(_NAME)
        .add_step("start", read_objective, 9.0, amount=2.0)
        .add_step("mid", read_objective, amount=2.0)
        .add_step("c", read_objective, Output("start"), amount=2.0)
        .add_step("d", read_objective, amount=2.0)
        .add_step("e", read_objective, amount=2.0)
    )

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _build_move("c", before="mid"),
            _build_move("mid", after="e"),
            _build_objective_add("x", before="d", readers="keep"),
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "d")["input"] == _build_read("c")
    assert "d" not in _read_rewired(answer)
