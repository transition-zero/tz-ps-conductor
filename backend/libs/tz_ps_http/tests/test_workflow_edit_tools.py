from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent
from pydantic import JsonValue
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
    ProjectWorkflows,
    StoredWorkflow,
    Var,
    Workflow,
)
from tz_ps_workflow.graph import Comparison, ConditionStep, LoopStep, iterate_graph_steps
from tz_ps_workflow.steps import OnInfeasible, calculate, list_years, load, save, solve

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
            "removes 'raise-coal'; leave 'raise-coal' in place, where an update can change what "
            "it does",
            None,
            id="result",
        ),
    ],
)
def test_a_refused_read_names_a_remedy_that_the_edit_then_takes(
    call_tool: CallTool,
    workflow: Workflow,
    removed: str,
    message: str,
    remedy: dict[str, Any] | None,
) -> None:
    # Arrange
    stored = _store(workflow)
    update = {"op": "update_node", "id": removed, "set": {"keywords": {"cost_per_mwh": 2}}}
    remove = {"op": "remove_node", "id": removed}

    # Act
    refused = _edit(call_tool, stored, remove)
    taken = _edit(call_tool, stored, *([update] if remedy is None else [remove, remedy]))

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
def test_an_operation_with_no_op_of_the_five_is_refused_naming_them(
    call_tool: CallTool, operation: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    refusal = _read_refusal(result)
    assert (
        "'op' is one of 'add_node', 'update_node', 'move_node', 'duplicate_node' and 'remove_node'"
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
