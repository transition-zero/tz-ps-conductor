from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent
from tz_ps_testing.workflow_runs import build_raise_gas_workflow
from tz_ps_testing.workflow_steps import (
    Fuel,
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
    ProjectWorkflows,
    StoredWorkflow,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import OnInfeasible, list_years, load, save, solve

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
def test_an_operation_that_mixes_a_node_and_a_test_is_refused(
    call_tool: CallTool, operation: dict[str, Any]
) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    assert "validation error" in _read_refusal(result)
