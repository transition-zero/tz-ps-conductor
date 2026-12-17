"""``edit_workflow`` on the inputs and the functions of a workflow."""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent
from tz_ps_testing.workflow_runs import build_raise_gas_workflow
from tz_ps_testing.workflow_steps import Fuel, get_fuel, set_fuel_cost, set_marginal_cost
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
from tz_ps_workflow.graph import Comparison
from tz_ps_workflow.steps import load, save

from tz_ps_conductor import Network, Project

pytestmark = pytest.mark.usefixtures("registered_frameworks")

CallTool = Callable[..., CallToolResult]

_PROJECT = "Demo"
_NAME = "raise-gas"
_BASE = {"name": "base", "type": "NetworkRef", "framework": "pypsa"}
_NET = {"name": "net", "type": "Network"}
_COST = {"name": "cost", "type": "float", "default": 10.0}


@pytest.fixture(autouse=True)
def project() -> Project:
    return Project.create(_PROJECT)


def _build_costs() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_cost", float, default=60.0)
        .add_variable("coal_cost", float, default=80.0)
        .add_step("load", load, Var("base"))
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("gas_cost"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=Var("coal_cost"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_top_ups() -> Workflow:
    """``raise-gas`` reads ``net`` by position, and ``second`` gives it by name."""
    top_up = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=20.0)
        .set_result(Output("raise-coal"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("dear", float, default=90.0)
        .add_function("top-up", top_up)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up")
        .add_call("second", "top-up", net=Output("first"), cost=Var("dear"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _store(workflow: Workflow) -> StoredWorkflow:
    return ProjectWorkflows.get(_PROJECT).add(workflow, title="First")


def _edit(
    call_tool: CallTool, stored: StoredWorkflow, *operations: dict[str, Any], **settings: int
) -> Any:
    sent = {
        "project": _PROJECT,
        "workflow": _NAME,
        "expected_version_id": stored.version.version_id,
        "operations": list(operations),
    }
    return call_tool("edit_workflow", sent, **settings)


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


def _build_read(step_id: str, *attributes: str) -> dict[str, Any]:
    return {"$output": step_id, "attributes": list(attributes)}


def _build_cost_node(node_id: str, cost: Any = 5, **fields: Any) -> dict[str, Any]:
    keywords = {"generator": "wind", "cost_per_mwh": cost}
    kind = {"kind": "step", "step": "testing.set_marginal_cost"}
    return {**kind, "id": node_id, "keywords": keywords, **fields}


def _get_node(nodes: list[dict[str, Any]], node_id: str) -> dict[str, Any]:
    return next(node for node in nodes if node.get("id") == node_id)


def _set_inputs(*inputs: dict[str, Any]) -> dict[str, Any]:
    return {"op": "set_inputs", "inputs": list(inputs)}


def _update_function(**fields: Any) -> dict[str, Any]:
    return {"op": "update_function", "name": "top-up", **fields}


def test_a_renamed_input_is_renamed_in_each_read_of_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(build_raise_gas_workflow(_NAME))
    inputs = _set_inputs(
        {**_BASE, "name": "network", "renamed_from": "base"},
        {"name": "added_mw", "type": "float", "default": 20, "renamed_from": "step_mw"},
        {"name": "limit", "type": "int", "default": 10, "renamed_from": "max_passes"},
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, inputs))

    # Assert
    assert answer["form"]["variables"] == [
        {**_BASE, "name": "network"},
        {"name": "added_mw", "type": "float", "default": 20.0},
        {"name": "limit", "type": "int", "default": 10},
    ]
    steps = answer["form"]["steps"]
    loop = _get_node(steps, "raise-loop")
    assert _get_node(steps, "load")["input"] == {"$var": "network"}
    assert _get_node(steps, "save")["keywords"]["as_new_version_of"] == {"$var": "network"}
    assert loop["max_passes"] == {"$var": "limit"}
    assert _get_node(loop["body"], "raise")["keywords"]["p_nom"] == {"$add": {"$var": "added_mw"}}
    assert (answer["rewired"], answer["title"]) == ([], "set the inputs")


def test_two_inputs_can_take_each_other_s_name(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())
    inputs = _set_inputs(
        _BASE,
        {"name": "coal_cost", "type": "float", "default": 60.0, "renamed_from": "gas_cost"},
        {"name": "gas_cost", "type": "float", "default": 80.0, "renamed_from": "coal_cost"},
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, inputs))

    # Assert
    steps = answer["form"]["steps"]
    assert _get_node(steps, "raise-gas")["keywords"]["cost_per_mwh"] == {"$var": "coal_cost"}
    assert _get_node(steps, "raise-coal")["keywords"]["cost_per_mwh"] == {"$var": "gas_cost"}


def test_the_inputs_with_no_default_go_first_and_each_part_keeps_its_order(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    gas = {"name": "gas_cost", "type": "float", "default": 60}
    coal = {"name": "coal_cost", "type": "float", "default": 80}
    note, fuel = {"name": "note", "type": "str"}, {"name": "fuel", "type": "Fuel"}

    # Act
    answer = _read_answer(_edit(call_tool, stored, _set_inputs(coal, note, gas, _BASE, fuel)))

    # Assert
    names = [variable["name"] for variable in answer["form"]["variables"]]
    assert names == ["note", "base", "fuel", "coal_cost", "gas_cost"]


def test_an_input_that_a_node_reads_is_not_removed_unless_the_edit_updates_the_node(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    remove = _set_inputs(_BASE, {"name": "coal_cost", "type": "float", "default": 80.0})
    update = {"op": "update_node", "id": "raise-gas", "set": {"keywords": {"cost_per_mwh": 5}}}

    # Act
    refused = _edit(call_tool, stored, remove)

    # Assert
    assert _read_refusal(refused) == (
        "the node 'raise-gas' reads 'gas_cost' as its keyword 'cost_per_mwh', and this edit "
        "removes the variable 'gas_cost'; update 'raise-gas' to read another value, or remove "
        "it too, in the same edit; or, if it was renamed, send its old name 'gas_cost' as "
        "renamed_from beside its new name; nothing was saved"
    )
    answer = _read_answer(_edit(call_tool, stored, remove, update))
    assert [held["name"] for held in answer["form"]["variables"]] == ["base", "coal_cost"]


def test_a_removed_input_that_is_still_read_does_not_give_its_name_to_another(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    inputs = _set_inputs(
        _BASE, {"name": "coal_cost", "type": "float", "default": 1.0, "renamed_from": "gas_cost"}
    )
    update = {"op": "update_node", "id": "raise-coal", "set": {"keywords": {"cost_per_mwh": 5}}}

    # Act
    refused = _edit(call_tool, stored, inputs)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'raise-coal' reads 'coal_cost' as its keyword 'cost_per_mwh', and this edit "
        "gives that name to the variable that was 'gas_cost'; update 'raise-coal' to "
        "read another value in an operation before this one"
    )
    answer = _read_answer(_edit(call_tool, stored, update, inputs))
    reads = _get_node(answer["form"]["steps"], "raise-gas")["keywords"]["cost_per_mwh"]
    assert reads == {"$var": "coal_cost"}


def test_one_edit_changes_the_type_of_an_input_and_the_node_that_reads_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("fuel", str, default="gas")
        .add_step("load", load, Var("base"))
        .add_step("raise", set_fuel_cost, carrier=Var("fuel"), cost_per_mwh=60.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    retype = _set_inputs(_BASE, {"name": "fuel", "type": "Fuel", "default": "coal"})
    reads = {"generators": ["gas"], "carrier": {"$var": "fuel"}}
    node = {"kind": "step", "id": "relabel", "step": "testing.set_carrier", "keywords": reads}

    # Act
    result = _edit(
        call_tool,
        stored,
        retype,
        {"op": "add_node", "node": node, "position": {"after": "raise"}},
        {"op": "update_node", "id": "raise", "set": {"keywords": {"carrier": "gas"}}},
    )

    # Assert
    _read_answer(result)
    [_, fuel] = ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph.variables
    assert (fuel.value_type, fuel.default) == (Fuel, Fuel.COAL)


def test_a_value_of_a_later_operation_is_read_back_by_the_new_type_of_an_input(
    call_tool: CallTool,
) -> None:
    # Arrange
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("fuel", str, default="gas")
        .add_step("load", load, Var("base"))
        .add_condition(
            "pick",
            Comparison(Var("fuel"), "==", "gas"),
            then=Branch().add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=60.0),
            otherwise=Branch(),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    test = {"$compare": {"left": {"$var": "fuel"}, "operator": "==", "right": "coal"}}

    # Act
    result = _edit(
        call_tool,
        stored,
        _set_inputs(_BASE, {"name": "fuel", "type": "Fuel", "default": "coal"}),
        {"op": "update_node", "id": "pick", "set": {"condition": test}},
    )

    # Assert
    _read_answer(result)
    assert "== Fuel.COAL" in ProjectWorkflows.get(_PROJECT).read_code(_NAME)


@pytest.mark.parametrize(
    ("inputs", "message"),
    [
        pytest.param(
            [{**_BASE, "renamed_from": "no_such_input"}],
            "the variable 'base' is renamed from 'no_such_input', and the workflow 'raise-gas' "
            "has no variable 'no_such_input'",
            id="no-old-name",
        ),
        pytest.param(
            [_BASE, {**_BASE, "name": "other", "renamed_from": "base"}],
            "both 'base' and 'other' take the place of the variable 'base'",
            id="two-of-one",
        ),
        pytest.param(
            [_BASE, {"name": "year", "type": "float"}, {"name": "year", "type": "int"}],
            "the workflow would be refused at operations: the workflow 'raise-gas' already has "
            "a variable 'year'",
            id="twice",
        ),
        pytest.param(
            [_BASE, {"name": "year", "type": "date"}],
            "the workflow would be refused at operations.0.inputs.1.type: ",
            id="type",
        ),
        pytest.param(
            [_BASE, {"name": "year", "type": "int", "default": "soon"}],
            "the workflow would be refused at operations.0.inputs.1: ",
            id="default",
        ),
    ],
)
def test_inputs_that_cannot_stand_are_refused_at_their_place(
    call_tool: CallTool, inputs: list[dict[str, Any]], message: str
) -> None:
    # Arrange
    stored = _store(_build_costs())

    # Act
    result = _edit(call_tool, stored, _set_inputs(*inputs))

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith(message)
    assert refusal.endswith("; nothing was saved")


def test_one_edit_adds_a_function_and_its_call(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_costs())
    given = {"generator": "wind", "cost_per_mwh": {"$param": "cost"}}
    inner = {"kind": "step", "step": "testing.set_marginal_cost", "keywords": given}
    function = {
        "op": "add_function",
        "name": "top-up",
        "parameters": [_NET, {"name": "cost", "type": "float", "default": 10}],
        "steps": [inner, {**inner, "id": "last"}],
        "result": _build_read("last"),
    }
    call = {"kind": "call", "function": "top-up", "arguments": {"cost": 25}}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            function,
            {"op": "add_node", "node": call, "position": {"before": "save"}},
        )
    )

    # Assert
    [added] = answer["form"]["functions"]
    assert [node["id"] for node in added["steps"]] == ["set-marginal-cost", "last"]
    assert added["parameters"] == [_NET, _COST]
    assert added["result"] == _build_read("last")
    assert _get_node(answer["form"]["steps"], "top-up")["arguments"] == {"cost": 25.0}
    assert answer["ids"] == ["top-up"]
    assert answer["title"] == "add 1 function, add 1 node"


def test_a_function_of_a_name_or_a_node_id_that_is_taken_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    function = {
        "op": "add_function",
        "name": "top-up",
        "parameters": [_NET],
        "steps": [_build_cost_node("load")],
        "result": _build_read("load"),
    }

    # Act
    taken_name = _read_refusal(_edit(call_tool, stored, function))
    taken_id = _read_refusal(_edit(call_tool, stored, {**function, "name": "other"}))
    bad_name = _read_refusal(_edit(call_tool, stored, {**function, "name": "Top Up"}))
    remove = {"op": "remove_node", "id": "second"}
    reused = {**function, "name": "other", "steps": [_build_cost_node("second")]}
    removed_id = _read_refusal(_edit(call_tool, stored, remove, reused))

    # Assert
    assert "the workflow 'raise-gas' already has a function 'top-up'" in taken_name
    assert taken_id.startswith("the workflow would be refused at step 'load': ")
    assert bad_name.startswith("the workflow would be refused at operations.0.name: ")
    assert "this edit removes a node 'second'" in removed_id


def test_a_renamed_parameter_is_renamed_in_each_read_and_in_each_call(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    parameters = [
        {"name": "network", "type": "Network", "renamed_from": "net"},
        {**_COST, "name": "amount", "renamed_from": "cost"},
    ]

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, _update_function(new_name="boost", parameters=parameters))
    )

    # Assert
    [function] = answer["form"]["functions"]
    assert function["name"] == "boost"
    assert [held["name"] for held in function["parameters"]] == ["network", "amount"]
    raise_gas = _get_node(function["steps"], "raise-gas")
    assert "input" not in raise_gas
    assert raise_gas["keywords"]["cost_per_mwh"] == {"$param": "amount"}
    steps = answer["form"]["steps"]
    assert _get_node(steps, "first") == {"kind": "call", "id": "first", "function": "boost"}
    assert _get_node(steps, "second") == {
        "kind": "call",
        "id": "second",
        "function": "boost",
        "arguments": {"amount": {"$var": "dear"}},
    }
    assert (answer["rewired"], answer["title"]) == ([], "update 1 function")


def test_a_renamed_parameter_is_renamed_in_the_result(call_tool: CallTool) -> None:
    # Arrange
    body = FunctionBody().add_parameter("net", Network).set_result(Var("net"))
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up")
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    parameters = [{"name": "network", "type": "Network", "renamed_from": "net"}]

    # Act
    answer = _read_answer(_edit(call_tool, stored, _update_function(parameters=parameters)))

    # Assert
    [function] = answer["form"]["functions"]
    assert function["result"] == {"$param": "network"}
    assert answer["rewired"] == []


def test_one_edit_adds_a_required_parameter_and_gives_each_call_its_argument(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    add = _update_function(parameters=[_NET, {"name": "generator", "type": "str"}, _COST])
    read = {"generator": {"$param": "generator"}}
    update = {"op": "update_node", "id": "raise-gas", "set": {"keywords": read}}
    first, second = (
        {"op": "update_node", "id": call, "set": {"arguments": {"generator": generator}}}
        for call, generator in (("first", "gas"), ("second", "coal"))
    )

    # Act
    refused = _edit(call_tool, stored, add, update, first)

    # Assert
    assert _read_refusal(refused).startswith(
        "the workflow would be refused at step 'second', parameter 'generator': "
    )
    answer = _read_answer(_edit(call_tool, stored, add, update, first, second))
    steps = answer["form"]["steps"]
    assert _get_node(steps, "first")["arguments"] == {"generator": "gas"}
    assert _get_node(steps, "second")["arguments"]["generator"] == "coal"


def test_an_argument_is_read_back_by_the_type_of_a_parameter_the_edit_changed(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    parameters = [_NET, _COST, {"name": "share", "type": "float", "default": 1}]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update_function(parameters=parameters),
            {"op": "update_node", "id": "first", "set": {"arguments": {"share": 2}}},
        )
    )

    # Assert
    [call] = [step for step in _read_stored_steps() if step.step_id == "first"]
    assert repr(dict(call.arguments)["share"]) == "2.0"
    assert answer["rewired"] == []


def _read_stored_steps() -> Any:
    return ProjectWorkflows.get(_PROJECT).open(_NAME).workflow._graph.steps


@pytest.mark.parametrize(
    ("parameters", "message"),
    [
        pytest.param(
            [_NET],
            "the node 'raise-gas' reads 'cost' as its keyword 'cost_per_mwh', and this edit "
            "removes the parameter 'cost' of the function 'top-up'; update 'raise-gas'",
            id="by-name",
        ),
        pytest.param(
            [_COST],
            "the node 'raise-gas' reads 'net' as its input, and this edit removes the "
            "parameter 'net' of the function 'top-up'; update 'raise-gas'",
            id="by-position",
        ),
        pytest.param(
            [{"name": "other", "type": "Network"}, _COST],
            "the node 'raise-gas' reads 'net' as its input, and this edit removes the "
            "parameter 'net' of the function 'top-up'; update 'raise-gas'",
            id="by-position-and-another-takes-its-place",
        ),
        pytest.param(
            [_NET, {**_COST, "renamed_from": "price"}],
            "the parameter 'cost' is renamed from 'price', and the function 'top-up' has no "
            "parameter 'price'",
            id="no-old-name",
        ),
        pytest.param(
            [{"name": "cost", "type": "float", "default": "dear"}],
            "the workflow would be refused at operations.0.parameters.0: ",
            id="default",
        ),
        pytest.param(
            [_NET, {"name": "cost", "type": "NetworkRef"}],
            "the workflow would be refused at operations.0.parameters.1.type: ",
            id="type",
        ),
    ],
)
def test_parameters_that_cannot_stand_are_refused(
    call_tool: CallTool, parameters: list[dict[str, Any]], message: str
) -> None:
    # Arrange
    stored = _store(_build_top_ups())

    # Act
    result = _edit(call_tool, stored, _update_function(parameters=parameters))

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith(message)
    assert refusal.endswith("; nothing was saved")


def test_a_parameter_that_the_result_reads_is_not_removed_unless_the_edit_sets_the_result(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    give_back_cost = _update_function(result={"$param": "cost"})
    remove = _update_function(parameters=[_NET])
    update = {"op": "update_node", "id": "raise-gas", "set": {"keywords": {"cost_per_mwh": 5}}}
    give_back_network = _update_function(result={"$param": "net"})

    # Act
    refused = _edit(call_tool, stored, update, give_back_cost, remove)

    # Assert
    assert _read_refusal(refused).startswith(
        "the function 'top-up' reads 'cost' as its result, and this edit removes the parameter "
        "'cost' of the function 'top-up'; give the function 'top-up' another result with "
        "update_function in the same edit"
    )
    answer = _read_answer(
        _edit(call_tool, stored, update, give_back_cost, remove, give_back_network)
    )
    assert answer["form"]["functions"][0]["result"] == {"$param": "net"}


def test_a_removed_parameter_takes_what_each_call_gave_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update_function(parameters=[_NET]),
            {"op": "update_node", "id": "raise-gas", "set": {"keywords": {"cost_per_mwh": 5}}},
            {"op": "update_node", "id": "second", "new_id": "again"},
        )
    )

    # Assert
    assert "arguments" not in _get_node(answer["form"]["steps"], "again")
    dropped = {"node": "again", "read": {"argument": "cost"}, "was": {"$var": "dear"}, "now": None}
    assert dropped in answer["rewired"]


def test_a_parameter_that_takes_a_removed_one_s_name_keeps_its_own_arguments(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("low", float, default=1.0)
        .add_parameter("cost", float, default=2.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("low"))
        .set_result(Output("raise-gas"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("cheap", float, default=3.0)
        .add_variable("dear", float, default=90.0)
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", low=Var("cheap"), cost=Var("dear"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    answer = _read_answer(
        _edit(
            call_tool, stored, _update_function(parameters=[_NET, {**_COST, "renamed_from": "low"}])
        )
    )

    # Assert
    [function] = answer["form"]["functions"]
    assert function["steps"][0]["keywords"]["cost_per_mwh"] == {"$param": "cost"}
    assert _get_node(answer["form"]["steps"], "first")["arguments"] == {"cost": {"$var": "cheap"}}
    dropped = {"node": "first", "read": {"argument": "cost"}, "was": {"$var": "dear"}, "now": None}
    assert answer["rewired"] == [dropped]


def test_a_call_that_no_operation_names_does_not_start_to_give_a_network(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("source", Network)
        .add_step("fuel", get_fuel, generator="gas")
        .set_result(Output("fuel"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", source=Output("load"))
        .add_step("save", save, Output("load"), as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    parameters = [{"name": "other", "type": "Network"}]
    change = _update_function(parameters=parameters)
    read = {"op": "update_node", "id": "fuel", "set": {"input": {"$param": "other"}}}

    # Act
    refused = _edit(call_tool, stored, change, read)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'first' would give 'load' to the parameter 'other' of the function 'top-up', "
        "which took no network from it before, and no operation states that input; "
    )
    by_position = {"op": "update_node", "id": "first", "clear": [{"field": "input"}]}
    _read_answer(_edit(call_tool, stored, change, read, by_position))


def test_the_node_a_function_gives_back_is_removed_when_the_edit_sets_the_result(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    remove = {"op": "remove_node", "id": "raise-coal"}

    # Act
    refused = _edit(call_tool, stored, remove)

    # Assert
    assert _read_refusal(refused) == (
        "the function 'top-up' reads 'raise-coal' by name as its result, and this edit removes "
        "'raise-coal'; give the function 'top-up' another result with update_function in the "
        "same edit; nothing was saved"
    )
    set_result = _update_function(result=_build_read("raise-gas"))
    answer = _read_answer(_edit(call_tool, stored, remove, set_result))
    assert answer["form"]["functions"][0]["result"] == _build_read("raise-gas")
    assert {
        "function": "top-up",
        "read": "result",
        "was": _build_read("raise-coal"),
        "now": _build_read("raise-gas"),
    } in answer["rewired"]


def test_a_result_that_reads_nothing_is_refused_at_its_place(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())

    # Act
    result = _edit(call_tool, stored, _update_function(result=5))

    # Assert
    assert _read_refusal(result).startswith(
        "the workflow would be refused at operations.0.result: the result of a function reads"
    )


def test_a_removed_node_leaves_its_reader_a_parameter_that_the_edit_renames(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    parameters = [{"name": "network", "type": "Network", "renamed_from": "net"}, _COST]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "raise-gas"},
            _update_function(new_name="boost", parameters=parameters),
        )
    )

    # Assert
    assert answer["rewired"] == [
        {
            "node": "raise-coal",
            "read": "input",
            "was": _build_read("raise-gas"),
            "now": {"$param": "network"},
        }
    ]


def test_a_function_that_a_call_uses_is_not_removed(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    remove = {"op": "remove_function", "name": "top-up"}
    calls = [{"op": "remove_node", "id": call} for call in ("second", "first")]

    # Act
    refused = _edit(call_tool, stored, calls[0], remove)

    # Assert
    assert _read_refusal(refused) == (
        "the call 'first' uses the function 'top-up', so this edit cannot remove it; remove "
        "each call of it, or update it to call another function, in an operation before this "
        "one; nothing was saved"
    )
    answer = _read_answer(_edit(call_tool, stored, *calls, remove))
    assert "functions" not in answer["form"]
    assert answer["title"] == "remove 2 nodes, remove 1 function"


def test_a_function_takes_the_name_of_one_the_edit_removed(call_tool: CallTool) -> None:
    # Arrange
    spare = FunctionBody().add_parameter("net", Network).set_result(Var("net"))
    stored = _store(_build_top_ups().add_function("spare", spare))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_function", "name": "spare"},
            _update_function(new_name="spare"),
        )
    )

    # Assert
    [function] = answer["form"]["functions"]
    assert (function["name"], function["result"]) == ("spare", _build_read("raise-coal"))
    assert answer["rewired"] == []


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        pytest.param(
            {"op": "update_function", "name": "no-such", "result": {"$param": "net"}},
            "the workflow 'raise-gas' has no function 'no-such'",
            id="update",
        ),
        pytest.param(
            {"op": "remove_function", "name": "no-such"},
            "the workflow 'raise-gas' has no function 'no-such'",
            id="remove",
        ),
        pytest.param(
            {"op": "update_function", "name": "spare", "new_name": "top-up"},
            "the workflow would be refused at operations: the workflow 'raise-gas' already has "
            "a function 'top-up'",
            id="taken-name",
        ),
        pytest.param(
            {"op": "update_function", "name": "spare", "new_name": "Top Up"},
            "the workflow would be refused at operations.0.new_name: ",
            id="malformed-name",
        ),
    ],
)
def test_an_operation_on_a_function_that_cannot_be_applied_is_refused(
    call_tool: CallTool, operation: dict[str, Any], message: str
) -> None:
    # Arrange
    spare = FunctionBody().add_parameter("net", Network).set_result(Var("net"))
    stored = _store(_build_top_ups().add_function("spare", spare))

    # Act
    result = _edit(call_tool, stored, operation)

    # Assert
    refusal = _read_refusal(result)
    assert refusal.startswith(message)
    assert refusal.endswith("; nothing was saved")


def test_a_step_moved_out_of_a_function_reports_the_parameter_it_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    spare = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .set_result(Output("raise-oil"))
    )
    stored = _store(_build_costs().add_function("spare", spare))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "move_node", "id": "raise-oil", "position": {"after": "load"}},
            {"op": "remove_function", "name": "spare"},
        )
    )

    # Assert
    assert {
        "node": "raise-oil",
        "read": "input",
        "was": {"$param": "net"},
        "now": _build_read("load"),
    } in answer["rewired"]


def test_a_renamed_input_leaves_a_parameter_of_the_same_name(call_tool: CallTool) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .set_result(Output("raise-gas"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("cost", float, default=90.0)
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", cost=Var("cost"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    inputs = _set_inputs(_BASE, {**_COST, "name": "price", "renamed_from": "cost"})

    # Act
    answer = _read_answer(_edit(call_tool, stored, inputs))

    # Assert
    [function] = answer["form"]["functions"]
    assert function["parameters"] == [_NET, _COST]
    assert function["steps"][0]["keywords"]["cost_per_mwh"] == {"$param": "cost"}
    assert _get_node(answer["form"]["steps"], "first")["arguments"] == {"cost": {"$var": "price"}}


def test_a_step_moved_out_of_a_removed_function_does_not_read_a_node_left_in_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    spare = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .add_step("raise-wind", set_marginal_cost, generator="wind", cost_per_mwh=1.0)
        .add_step(
            "raise-sun", set_marginal_cost, Output("raise-oil"), generator="sun", cost_per_mwh=1.0
        )
        .set_result(Output("raise-wind"))
    )
    stored = _store(_build_costs().add_function("spare", spare))

    # Act
    result = _edit(
        call_tool,
        stored,
        {"op": "move_node", "id": "raise-sun", "position": {"after": "load"}},
        {"op": "remove_function", "name": "spare"},
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'raise-sun' reads 'raise-oil' by name as its input, and this edit removes "
        "'raise-oil'; update 'raise-sun' to read another node"
    )


def test_a_node_added_with_the_name_of_a_function_does_not_hide_a_change_to_its_result(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    add = {"op": "add_node", "node": _build_cost_node("top-up"), "position": {"before": "save"}}

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, add, _update_function(result=_build_read("raise-gas")))
    )

    # Assert
    assert {
        "function": "top-up",
        "read": "result",
        "was": _build_read("raise-coal"),
        "now": _build_read("raise-gas"),
    } in answer["rewired"]


def test_a_call_gives_the_type_of_a_function_that_stands_after_the_one_it_is_in(
    call_tool: CallTool,
) -> None:
    # Arrange
    outer = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("fuel", get_fuel, generator="gas")
        .set_result(Output("fuel"))
    )
    raised = Branch().add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("outer", outer)
        .add_step("load", load, Var("base"))
        .add_call("stage", "outer")
        .add_step(
            "raise-coal", set_marginal_cost, Output("load"), generator="coal", cost_per_mwh=1.0
        )
        .add_condition(
            "pick", Comparison(Output("stage"), "==", Fuel.GAS), then=raised, otherwise=Branch()
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    stage = {
        "kind": "step",
        "id": "read-stage",
        "step": "testing.get_stage",
        "keywords": {"generator": "gas"},
    }
    inner = {
        "op": "add_function",
        "name": "inner",
        "parameters": [_NET],
        "steps": [stage],
        "result": _build_read("read-stage"),
    }
    call = {"kind": "call", "id": "inner-call", "function": "inner", "input": {"$param": "net"}}
    test = {"$compare": {"left": _build_read("stage"), "operator": "==", "right": "final"}}

    # Act
    result = _edit(
        call_tool,
        stored,
        inner,
        {"op": "add_node", "node": call, "position": {"after": "fuel"}},
        {
            "op": "update_function",
            "name": "outer",
            "result": _build_read("inner-call"),
        },
        {"op": "update_node", "id": "pick", "set": {"condition": test}},
    )

    # Assert
    _read_answer(result)
    assert "== Stage.FINAL" in ProjectWorkflows.get(_PROJECT).read_code(_NAME)


def test_a_read_by_name_inside_an_added_function_stays_when_a_node_is_put_above_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    function = {
        "op": "add_function",
        "name": "top-up",
        "parameters": [_NET],
        "steps": [
            _build_cost_node("one"),
            _build_cost_node("two", input=_build_read("one")),
            _build_cost_node("three"),
        ],
        "result": _build_read("three"),
    }
    added = [
        {"op": "add_node", "node": _build_cost_node(node_id), "position": {"after": above}}
        for node_id, above in (("below-one", "one"), ("below-two", "two"))
    ]

    # Act
    answer = _read_answer(_edit(call_tool, stored, function, *added))

    # Assert
    steps = answer["form"]["functions"][0]["steps"]
    assert _get_node(steps, "two")["input"] == _build_read("one")
    assert "input" not in _get_node(steps, "three")


def test_a_test_that_came_in_an_added_function_is_named_once_it_moves_to_another_loop(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    condition = {"$compare": {"left": {"$pass_number": {}}, "operator": ">=", "right": 2}}
    test = {"kind": "finished_when", "condition": condition, "value": {"$loop_input": {}}}
    loop = {"kind": "loop_until", "max_passes": 3, "on_limit": "stop"}
    function = {
        "op": "add_function",
        "name": "top-up",
        "parameters": [_NET],
        "steps": [
            {**loop, "id": "once", "body": [_build_cost_node("raise"), test]},
            {**loop, "id": "again", "body": [_build_cost_node("lower"), test]},
        ],
        "result": _build_read("again"),
    }

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            function,
            {"op": "remove_node", "test": {"loop": "again", "index": 0}},
            {
                "op": "move_node",
                "test": {"loop": "once", "index": 0},
                "position": {"after": "lower"},
            },
            {"op": "remove_node", "id": "once"},
        )
    )

    # Assert
    assert answer["ids"] == [{"loop": "again", "index": 0}]


def _build_two_networks() -> Workflow:
    """``first`` gives ``net`` as its input from a node that is not the one above it."""
    merge = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("other", Network)
        .add_step("raise-gas", set_marginal_cost, Var("other"), generator="gas", cost_per_mwh=1.0)
        .set_result(Output("raise-gas"))
    )
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("merge", merge)
        .add_step("load", load, Var("base"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_call("first", "merge", Output("load"), other=Output("raise-coal"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def test_the_input_of_a_call_goes_with_the_parameter_that_took_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_two_networks())
    remove = {
        "op": "update_function",
        "name": "merge",
        "parameters": [{"name": "other", "type": "Network"}],
    }

    # Act
    answer = _read_answer(_edit(call_tool, stored, remove))

    # Assert
    call = _get_node(answer["form"]["steps"], "first")
    assert "input" not in call
    assert call["arguments"] == {"other": _build_read("raise-coal")}
    dropped = {"node": "first", "read": "input", "was": _build_read("load"), "now": None}
    assert answer["rewired"] == [dropped]


def test_the_input_of_a_call_follows_the_parameter_that_took_it(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_two_networks())
    parameters = [
        {"name": "other", "type": "Network"},
        {"name": "grid", "type": "Network", "renamed_from": "net"},
    ]
    swap = {"op": "update_function", "name": "merge", "new_name": "join", "parameters": parameters}

    # Act
    answer = _read_answer(_edit(call_tool, stored, swap))

    # Assert
    call = _get_node(answer["form"]["steps"], "first")
    assert "input" not in call
    assert call["arguments"] == {"other": _build_read("raise-coal"), "grid": _build_read("load")}
    assert answer["rewired"] == []


def test_a_function_is_removed_after_a_node_in_it_that_left_its_reader_a_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    spare = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .add_step("raise-sun", set_marginal_cost, Var("net"), generator="sun", cost_per_mwh=1.0)
        .add_step("raise-wind", set_marginal_cost, generator="wind", cost_per_mwh=1.0)
        .set_result(Output("raise-wind"))
    )
    stored = _store(_build_costs().add_function("spare", spare))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "raise-sun"},
            {"op": "remove_function", "name": "spare"},
        )
    )

    # Assert
    assert "functions" not in answer["form"]
    assert (answer["rewired"], answer["pinned"]) == ([], [])


def test_a_bridged_read_takes_the_new_names_of_the_parameter_and_its_function(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .add_step("raise-sun", set_marginal_cost, Var("net"), generator="sun", cost_per_mwh=1.0)
        .add_step("raise-wind", set_marginal_cost, generator="wind", cost_per_mwh=1.0)
        .set_result(Output("raise-wind"))
    )
    workflow = _build_costs().add_function("top-up", body)
    stored = _store(workflow)
    parameters = [{"name": "grid", "type": "Network", "renamed_from": "net"}]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "remove_node", "id": "raise-sun"},
            _update_function(new_name="boost", parameters=parameters),
        )
    )

    # Assert
    [function] = answer["form"]["functions"]
    assert _get_node(function["steps"], "raise-wind")["input"] == {"$param": "grid"}
    assert answer["pinned"] == [{"node": "raise-wind", "read": "input", "to": {"$param": "grid"}}]
    assert answer["rewired"] == [
        {
            "node": "raise-wind",
            "read": "input",
            "was": _build_read("raise-sun"),
            "now": {"$param": "grid"},
        }
    ]


def test_a_read_kept_below_a_new_node_takes_the_new_name_of_its_parameter(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    add = {
        "op": "add_node",
        "node": _build_cost_node("raise-wind"),
        "position": {"before": "raise-gas"},
        "readers": "keep",
    }
    parameters = [{"name": "grid", "type": "Network", "renamed_from": "net"}, _COST]

    # Act
    answer = _read_answer(_edit(call_tool, stored, add, _update_function(parameters=parameters)))

    # Assert
    assert answer["pinned"] == [{"node": "raise-gas", "read": "input", "to": {"$param": "grid"}}]
    assert answer["rewired"] == []


def test_a_read_of_a_removed_input_is_told_from_one_of_the_input_that_takes_its_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    update = {
        "op": "update_node",
        "id": "raise-coal",
        "set": {"keywords": {"cost_per_mwh": {"$var": "gas_cost"}}},
    }
    inputs = _set_inputs(
        _BASE, {"name": "coal_cost", "type": "float", "default": 60.0, "renamed_from": "gas_cost"}
    )

    # Act
    answer = _read_answer(_edit(call_tool, stored, update, inputs))

    # Assert
    assert answer["rewired"] == [
        {
            "node": "raise-coal",
            "read": {"keyword": "cost_per_mwh"},
            "was": {"$var": "coal_cost (removed)"},
            "now": {"$var": "coal_cost"},
        }
    ]


def test_a_plain_argument_of_a_removed_parameter_is_reported_as_dropped(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_parameter("fuel", Fuel, default=Fuel.GAS)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=5.0)
        .set_result(Output("raise-gas"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", cost=40.0, fuel=Fuel.COAL)
        .add_call("second", "top-up", cost=41.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    operations = [
        _update_function(parameters=[_NET]),
        {"op": "update_node", "id": "first", "new_id": "again"},
        {"op": "remove_node", "id": "second"},
    ]

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert "arguments" not in _get_node(answer["form"]["steps"], "again")
    assert answer["dropped"] == [
        {"node": "again", "parameter": "cost", "value": 40.0},
        {"node": "again", "parameter": "fuel", "value": "coal"},
    ]


def test_a_dropped_value_outlasts_the_form_under_the_response_cap(call_tool: CallTool) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .set_result(Var("net"))
    )
    stored = _store(_build_chain(body, cost=40.0))

    # Act
    result = _edit(call_tool, stored, _update_function(parameters=[_NET]), max_response_bytes=700)

    # Assert
    answer = _read_answer(result)
    assert answer["form_omitted"] is True
    assert answer["dropped"] == [{"node": "first", "parameter": "cost", "value": 40.0}]


def test_an_edit_that_drops_no_value_says_nothing_of_one(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    parameters = [_NET, {**_COST, "name": "price", "renamed_from": "cost"}]

    # Act
    answer = _read_answer(_edit(call_tool, stored, _update_function(parameters=parameters)))

    # Assert
    assert "dropped" not in answer


def test_a_call_pointed_at_another_function_keeps_what_it_gives_when_the_old_one_changes(
    call_tool: CallTool,
) -> None:
    # Arrange
    spare = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=1.0)
        .set_result(Var("net"))
    )
    stored = _store(_build_top_ups().add_function("spare", spare))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            {"op": "update_node", "id": "second", "set": {"function": "spare"}},
            _update_function(parameters=[_NET, {**_COST, "name": "price", "renamed_from": "cost"}]),
        )
    )

    # Assert
    assert _get_node(answer["form"]["steps"], "second")["arguments"] == {"cost": {"$var": "dear"}}
    assert answer["rewired"] == []


def test_a_loop_that_starts_from_a_removed_parameter_takes_a_node_above_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    loop = (
        LoopBody()
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .set_finished_when(PassNumber() >= 2, value=Output("raise-gas"))
    )
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("other", Network)
        .add_loop_until("repeat", max_passes=3, body=loop)
        .set_result(Output("repeat"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", other=Output("load"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    remove = _update_function(parameters=[{"name": "other", "type": "Network"}])
    node = _build_cost_node("raise-wind", input={"$param": "other"})
    name_call = {"op": "update_node", "id": "first", "clear": [{"argument": "other"}]}

    # Act
    refused = _edit(call_tool, stored, remove, name_call)

    # Assert
    assert _read_refusal(refused).endswith(
        "and this edit removes the parameter 'net' of the function 'top-up'; in the same edit, "
        "add or move the node that it should start from to directly above it; or, if it was "
        "renamed, send its old name 'net' as renamed_from beside its new name; nothing was saved"
    )
    add = {"op": "add_node", "node": node, "position": {"before": "repeat"}}
    answer = _read_answer(_edit(call_tool, stored, remove, name_call, add))
    assert {
        "node": "repeat",
        "read": "start",
        "was": {"$param": "net"},
        "now": _build_read("raise-wind"),
    } in answer["rewired"]


def _build_chain(body: FunctionBody, **arguments: Any) -> Workflow:
    """``first`` calls ``top-up`` below ``mid``, and reads it by position."""
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_step("mid", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_call("first", "top-up", **arguments)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_merge_body() -> FunctionBody:
    return (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("other", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .set_result(Output("raise-gas"))
    )


_OTHER = {"name": "other", "type": "Network"}
_FRESH = {"name": "fresh", "type": "Network"}


def _update(node_id: str, **fields: Any) -> dict[str, Any]:
    return {"op": "update_node", "id": node_id, **fields}


def test_each_network_of_a_removed_parameter_is_reported_when_another_takes_its_slot(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    operations = [
        _update_function(parameters=[_FRESH, _COST]),
        _update("raise-gas", set={"input": {"$param": "fresh"}}),
        _update("first", clear=[{"field": "input"}]),
        _update("first", new_id="again"),
    ]

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    reads = [read for read in answer["rewired"] if read["node"] == "again"]
    assert sorted(reads, key=str) == sorted(
        [
            {"node": "again", "read": "input", "was": _build_read("mid"), "now": None},
            {
                "node": "again",
                "read": {"argument": "other"},
                "was": _build_read("load"),
                "now": None,
            },
            {"node": "again", "read": "input", "was": None, "now": _build_read("mid")},
        ],
        key=str,
    )


@pytest.mark.parametrize(
    "named",
    [
        pytest.param([], id="unnamed"),
        pytest.param([_update("first", set={"arguments": {"cost": 3}})], id="for-another-argument"),
        pytest.param(
            [_update("first", set={"arguments": {"cost": 3}}, new_id="again")], id="and-renamed"
        ),
    ],
)
def test_a_call_gives_a_new_parameter_no_network_until_an_operation_states_its_input(
    call_tool: CallTool, named: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    call_id = "again" if "new_id" in str(named) else "first"
    change = [
        _update_function(parameters=[_FRESH, _COST]),
        _update("raise-gas", set={"input": {"$param": "fresh"}}),
        *named,
    ]

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert _read_refusal(refused) == (
        f"the node {call_id!r} would give 'mid' to the parameter 'fresh' of the function "
        "'top-up', which took no network from it before, and no operation states that input; "
        f"set or clear the input of {call_id!r} in an operation after the one that "
        "changes its function; nothing was saved"
    )
    state = _update(call_id, set={"input": _build_read("load")})
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    assert _get_node(answer["form"]["steps"], call_id)["input"] == _build_read("load")


def test_an_input_stated_for_a_parameter_that_goes_is_not_stated_for_the_next(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))

    # Act
    refused = _edit(
        call_tool,
        stored,
        _update("first", set={"input": _build_read("load")}),
        _update_function(parameters=[_FRESH, _COST]),
        _update("raise-gas", set={"input": {"$param": "fresh"}}),
    )

    # Assert
    assert "would give 'mid' to the parameter 'fresh'" in _read_refusal(refused)


def test_a_function_that_a_call_is_pointed_at_takes_no_network_it_gains_later(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = FunctionBody().add_parameter("cost", float, default=10.0).set_result(Var("cost"))
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("spare", body)
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "spare")
        .add_step("save", save, Output("load"), as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    refused = _edit(
        call_tool,
        stored,
        _update("first", set={"function": "top-up"}),
        _update_function(parameters=[_FRESH, _COST]),
    )

    # Assert
    assert "would give 'load' to the parameter 'fresh'" in _read_refusal(refused)


def test_a_name_that_is_removed_and_added_again_does_not_take_the_old_readers(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_costs())
    gas = {"name": "gas_cost", "type": "float", "default": 60.0}
    coal = {"name": "coal_cost", "type": "float", "default": 80.0}
    remove, add = _set_inputs(_BASE, gas), _set_inputs(_BASE, gas, {**coal, "default": 1.0})
    update = _update("raise-coal", set={"keywords": {"cost_per_mwh": 5}})

    # Act
    refused = _edit(call_tool, stored, remove, add)

    # Assert
    assert _read_refusal(refused) == (
        "the node 'raise-coal' reads 'coal_cost' as its keyword 'cost_per_mwh', and this edit "
        "removes the variable 'coal_cost' and gives its name to a new one; update 'raise-coal' "
        "to read another value in an operation before this one, or leave 'coal_cost' in the "
        "list that removed it; nothing was saved"
    )
    answer = _read_answer(_edit(call_tool, stored, remove, update, add))
    assert [held["name"] for held in answer["form"]["variables"]][-1] == "coal_cost"


@pytest.mark.parametrize(
    ("result", "left", "message"),
    [
        pytest.param(
            Output("raise-gas"),
            [_NET],
            "the node 'raise-gas' reads 'cost' as its keyword 'cost_per_mwh', and this edit "
            "removes the parameter 'cost' and gives its name to a new one; ",
            id="node",
        ),
        pytest.param(
            Var("other"),
            [_NET, _COST],
            "the function 'top-up' reads 'other' as its result, and this edit removes the "
            "parameter 'other' and gives its name to a new one; ",
            id="result",
        ),
        pytest.param(
            Output("raise-gas"),
            [_OTHER, _COST],
            "the node 'raise-gas' would read 'net' of the function 'top-up' as its input where "
            "it read 'net (removed)' of the function 'top-up', and no operation names it; ",
            id="by-position",
        ),
    ],
)
def test_a_parameter_that_is_removed_and_added_again_does_not_take_the_old_readers(
    call_tool: CallTool, result: Any, left: list[dict[str, Any]], message: str
) -> None:
    # Arrange
    body = _build_merge_body().set_result(result)
    stored = _store(_build_chain(body, other=Output("load")))
    every = [_NET, _OTHER, _COST]

    # Act
    refused = _edit(
        call_tool,
        stored,
        _update_function(parameters=left),
        _update_function(parameters=every),
        _update(
            "first", set={"input": _build_read("mid"), "arguments": {"other": _build_read("load")}}
        ),
    )

    # Assert
    assert _read_refusal(refused).startswith(message)


def test_a_call_by_position_keeps_its_network_when_its_parameter_moves(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    raise_gas = _update("raise-gas", set={"input": {"$param": "net"}})
    swap = _update_function(parameters=[_OTHER, _NET, _COST])

    # Act
    answer = _read_answer(_edit(call_tool, stored, raise_gas, swap))

    # Assert
    assert _get_node(answer["form"]["steps"], "first")["arguments"] == {
        "other": _build_read("load"),
        "net": _build_read("mid"),
    }
    assert answer["rewired"] == []
    assert answer["pinned"] == [
        {"node": "first", "read": {"argument": "net"}, "to": _build_read("mid")}
    ]


def test_a_call_in_a_branch_of_a_loop_keeps_its_network_when_its_parameter_moves(
    call_tool: CallTool,
) -> None:
    # Arrange
    then = Branch().add_call("first", "top-up", other=LoopInput())
    loop = (
        LoopBody()
        .add_condition("pick", Var("is_dear"), then=then, otherwise=Branch())
        .set_finished_when(PassNumber() >= 2, value=Output("pick"))
    )
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_dear", bool, default=True)
        .add_function("top-up", _build_merge_body())
        .add_step("load", load, Var("base"))
        .add_loop_until("repeat", max_passes=3, body=loop)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = _store(workflow)
    parameters = [_OTHER, {**_NET, "name": "grid", "renamed_from": "net"}, _COST]

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update("raise-gas", set={"input": {"$param": "net"}}),
            _update_function(new_name="boost", parameters=parameters),
        )
    )

    # Assert
    assert answer["rewired"] == []
    assert answer["pinned"] == [
        {"node": "first", "read": {"argument": "grid"}, "to": {"$loop_input": {}}}
    ]


def test_a_new_first_network_takes_none_from_a_call_whose_parameter_moved_down(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    change = [
        _update("raise-gas", set={"input": {"$param": "net"}}),
        _update_function(parameters=[_FRESH, _NET, _OTHER, _COST]),
    ]
    state = _update("first", set={"arguments": {"fresh": _build_read("load")}})

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert "would give 'mid' to the parameter 'fresh'" in _read_refusal(refused)
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    call = _get_node(answer["form"]["steps"], "first")
    assert call["arguments"]["net"] == _build_read("mid")
    assert [(read["read"], read["was"], read["now"]) for read in answer["rewired"]] == [
        ("input", None, _build_read("load"))
    ]


@pytest.mark.parametrize(
    ("is_kept", "is_swapped_back", "pinned"),
    [
        pytest.param(True, False, [{"argument": "net"}], id="kept"),
        pytest.param(True, True, ["input"], id="kept-and-back"),
        pytest.param(False, True, [], id="by-position-and-back"),
    ],
)
def test_a_pin_is_reported_at_the_parameter_that_it_feeds(
    call_tool: CallTool, is_kept: bool, is_swapped_back: bool, pinned: list[Any]
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    add = {
        "op": "add_node",
        "node": _build_cost_node("aside"),
        "position": {"before": "first"},
        "readers": "keep",
    }
    operations = [
        *([add] if is_kept else []),
        _update("raise-gas", set={"input": {"$param": "net"}}),
        _update_function(parameters=[_OTHER, _NET, _COST]),
        *([_update_function(parameters=[_NET, _OTHER, _COST])] if is_swapped_back else []),
    ]

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert answer["rewired"] == []
    assert answer["pinned"] == [
        {"node": "first", "read": read, "to": _build_read("mid")} for read in pinned
    ]


def _build_two_functions() -> Workflow:
    """``outer`` calls ``inner`` in ``inner-call``."""
    inner = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .set_result(Output("raise-oil"))
    )
    outer = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_call("inner-call", "inner")
        .set_result(Output("inner-call"))
    )
    return _build_costs().add_function("inner", inner).add_function("outer", outer)


def test_functions_that_an_edit_makes_call_each_other_are_refused_as_that(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_two_functions())
    call = {"kind": "call", "id": "outer-call", "function": "outer"}
    add = {"op": "add_node", "node": call, "position": {"after": "raise-oil"}}
    end_it: list[dict[str, Any]] = [
        {"op": "add_node", "node": _build_cost_node("spare"), "position": {"after": "inner-call"}},
        {"op": "update_function", "name": "outer", "result": _build_read("spare")},
        {"op": "remove_node", "id": "inner-call"},
    ]

    # Act
    refused = _edit(call_tool, stored, add)

    # Assert
    assert _read_refusal(refused) == (
        "the workflow would be refused at step 'outer-call': the functions 'inner' and 'outer' "
        "call each other: 'inner' calls 'outer' in 'outer-call' and 'outer' calls 'inner' in "
        "'inner-call'; a function may not call itself, through another function or not; "
        "nothing was saved"
    )
    _read_answer(_edit(call_tool, stored, add, *end_it))


def _remove(node_id: str) -> dict[str, Any]:
    return {"op": "remove_node", "id": node_id}


def _read_rewired(answer: dict[str, Any]) -> dict[str, tuple[Any, Any]]:
    return {read["node"]: (read["was"], read["now"]) for read in answer["rewired"]}


def _list_orders(*operations: dict[str, Any]) -> list[Any]:
    return [
        pytest.param(list(operations), id="in-order"),
        pytest.param(list(reversed(operations)), id="reversed"),
    ]


def test_a_first_node_and_the_result_keep_the_parameter_that_another_is_put_above(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body().set_result(Var("net")), other=Output("load")))
    parameters = [_OTHER, {**_NET, "name": "grid", "renamed_from": "net"}, _COST]

    # Act
    answer = _read_answer(_edit(call_tool, stored, _update_function(parameters=parameters)))

    # Assert
    [function] = answer["form"]["functions"]
    assert _get_node(function["steps"], "raise-gas")["input"] == {"$param": "grid"}
    assert function["result"] == {"$param": "grid"}
    assert answer["rewired"] == []
    assert answer["pinned"] == [
        {"node": "first", "read": {"argument": "grid"}, "to": _build_read("mid")},
        {"node": "raise-gas", "read": "input", "to": {"$param": "grid"}},
    ]


def _build_two_step_body() -> FunctionBody:
    return (
        _build_merge_body()
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .set_result(Output("raise-oil"))
    )


@pytest.mark.parametrize(
    "operations",
    _list_orders(_update_function(parameters=[_OTHER, _NET, _COST]), _remove("raise-gas")),
)
def test_a_node_below_a_removed_first_node_keeps_the_parameter_that_moved(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_two_step_body(), other=Output("load")))

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert _read_rewired(answer) == {"raise-oil": (_build_read("raise-gas"), {"$param": "net"})}
    assert {"node": "raise-oil", "read": "input", "to": {"$param": "net"}} in answer["pinned"]


@pytest.mark.parametrize(
    "operations", _list_orders(_update_function(parameters=[_OTHER, _COST]), _remove("raise-gas"))
)
def test_a_node_below_a_removed_first_node_needs_an_input_once_the_parameter_is_gone(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_two_step_body(), other=Output("load")))
    state_call = _update("first", clear=[{"field": "input"}])
    state_step = _update("raise-oil", clear=[{"field": "input"}])

    # Act
    refused = _edit(call_tool, stored, *operations, state_call)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'raise-oil' would read 'other' of the function 'top-up' as its input where it "
        "read 'raise-gas', and no operation names it; update 'raise-oil' in the same edit"
    )
    answer = _read_answer(_edit(call_tool, stored, *operations, state_call, state_step))
    assert _read_rewired(answer)["raise-oil"][1] == {"$param": "other"}


def test_what_a_removed_node_left_is_not_the_later_parameter_of_the_same_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = _build_merge_body().set_result(Output("raise-gas"))
    body.add_step("cut", set_marginal_cost, Var("net"), generator="oil", cost_per_mwh=1.0)
    body.add_step("raise-sun", set_marginal_cost, generator="sun", cost_per_mwh=1.0)
    stored = _store(_build_chain(body, other=Output("load")))
    operations = [
        _remove("cut"),
        _update("raise-gas", set={"input": {"$param": "other"}}),
        _update_function(parameters=[_OTHER, _COST]),
        _update_function(parameters=[_NET, _OTHER, _COST]),
        _update("first", clear=[{"field": "input"}]),
    ]

    # Act
    result = _edit(call_tool, stored, *operations)

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'raise-sun' would read 'raise-gas' as its input where it read 'cut', and no "
        "operation names it"
    )


def test_a_loop_named_for_another_field_still_needs_the_parameter_it_starts_from(
    call_tool: CallTool,
) -> None:
    # Arrange
    loop = LoopBody().add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
    loop.set_finished_when(PassNumber() >= 2, value=Output("raise-gas"))
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("other", Network)
        .add_loop_until("repeat", max_passes=3, body=loop)
        .set_result(Output("repeat"))
    )
    stored = _store(_build_chain(body, other=Output("load")))

    # Act
    result = _edit(
        call_tool,
        stored,
        _update_function(parameters=[_OTHER, _NET]),
        _update("repeat", set={"max_passes": 4}),
    )

    # Assert
    assert _read_refusal(result).startswith(
        "the node 'repeat' would read 'other' of the function 'top-up' as its start where it read "
        "'net' of the function 'top-up', and no operation says what it reads instead; in the same "
        "edit, add or move the node that it should start from to directly above it"
    )


def _build_gap(body: FunctionBody, **arguments: Any) -> Workflow:
    """``first`` reads ``cut`` by position, and ``cut`` reads ``load``, which is not above it."""
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_step("cut", set_marginal_cost, Output("load"), generator="oil", cost_per_mwh=1.0)
        .add_call("first", "top-up", **arguments)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


@pytest.mark.parametrize("is_swapped_back", [False, True])
def test_a_call_gives_what_a_removed_node_left_it_to_the_parameter_that_moved(
    call_tool: CallTool, is_swapped_back: bool
) -> None:
    # Arrange
    stored = _store(_build_gap(_build_merge_body(), other=Output("load")))
    swap = _update_function(parameters=[_OTHER, _NET, _COST])
    back = [_update_function(parameters=[_NET, _OTHER, _COST])] if is_swapped_back else []

    # Act
    answer = _read_answer(_edit(call_tool, stored, _remove("cut"), swap, *back))

    # Assert
    call = _get_node(answer["form"]["steps"], "first")
    assert call["arguments"] == {"other": _build_read("load"), "net": _build_read("load")}
    slot = "input" if is_swapped_back else {"argument": "net"}
    moved = {"node": "first", "read": slot, "was": _build_read("cut"), "now": _build_read("load")}
    assert answer["rewired"] == [moved]


def test_a_call_gives_a_new_parameter_nothing_that_a_removed_node_left_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = FunctionBody().add_parameter("cost", float, default=1.0).set_result(Var("cost"))
    workflow = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_step("aside", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_step("cut", set_marginal_cost, Output("load"), generator="oil", cost_per_mwh=1.0)
        .add_call("first", "top-up")
        .add_step("save", save, Output("load"), as_new_version_of=Var("base"))
    )
    stored = _store(workflow)

    # Act
    result = _edit(call_tool, stored, _update_function(parameters=[_FRESH, _COST]), _remove("cut"))

    # Assert
    assert "would give 'load' to the parameter 'fresh'" in _read_refusal(result)


def test_what_a_removed_node_left_a_call_goes_with_the_parameter_that_took_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_gap(_build_merge_body(), other=Output("load")))
    put_above = _update_function(parameters=[_FRESH, _NET, _OTHER, _COST])

    # Act
    refused = _edit(call_tool, stored, _remove("cut"), put_above)

    # Assert
    assert "would give 'aside' to the parameter 'fresh'" in _read_refusal(refused)


def test_a_new_parameter_that_a_later_operation_moves_down_takes_no_network(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))
    change = [
        _update_function(parameters=[_FRESH, _NET, _OTHER, _COST]),
        _update_function(parameters=[_NET, _FRESH, _OTHER, _COST]),
    ]
    state = _update("first", set={"arguments": {"fresh": _build_read("load")}})

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert "gives the parameter 'fresh' of the function 'top-up' no value" in _read_refusal(refused)
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    call = _get_node(answer["form"]["steps"], "first")
    assert call["arguments"] == {"other": _build_read("load"), "fresh": _build_read("load")}
    assert "input" not in call


def test_a_call_that_reads_by_position_again_keeps_the_network_of_its_own_parameter(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_merge_body(), other=Output("load")))

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update_function(parameters=[_FRESH, _NET, _OTHER, _COST]),
            _update("first", clear=[{"argument": "net"}]),
            _update_function(parameters=[_NET, _OTHER, _COST]),
        )
    )

    # Assert
    assert "input" not in _get_node(answer["form"]["steps"], "first")
    assert answer["rewired"] == []


def test_a_removed_node_hands_on_the_new_name_of_the_parameter_it_read(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = _build_merge_body()
    body.add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
    body.add_step(
        "raise-sun", set_marginal_cost, Output("raise-gas"), generator="sun", cost_per_mwh=1.0
    )
    body.add_step("raise-wind", set_marginal_cost, generator="wind", cost_per_mwh=1.0)
    stored = _store(_build_chain(body.set_result(Output("raise-wind")), other=Output("load")))
    rename = _update_function(
        parameters=[{**_NET, "name": "grid", "renamed_from": "net"}, _OTHER, _COST]
    )

    # Act
    answer = _read_answer(
        _edit(call_tool, stored, _remove("raise-gas"), rename, _remove("raise-sun"))
    )

    # Assert
    assert _read_rewired(answer)["raise-wind"] == (_build_read("raise-sun"), {"$param": "grid"})


def _build_gap_in_a_function() -> Workflow:
    """In ``outer``, the call ``aside`` takes no input, and the call ``mid`` reads it."""
    silent = (
        FunctionBody()
        .add_parameter("cost", float)
        .add_parameter("net", Network)
        .set_result(Var("net"))
    )
    outer = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("gas", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .add_call("aside", "silent", cost=1.0, net=Var("net"))
        .add_call("mid", "wrap")
        .add_step("coal", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .set_result(Output("coal"))
    )
    wrap = FunctionBody().add_parameter("net", Network).set_result(Var("net"))
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("silent", silent)
        .add_function("wrap", wrap)
        .add_function("outer", outer)
        .add_step("load", load, Var("base"))
        .add_call("first", "outer")
        .add_step("save", save, as_new_version_of=Var("base"))
    )


_KEEP = {
    "op": "add_node",
    "node": _build_cost_node("new"),
    "position": {"before": "mid"},
    "readers": "keep",
}
_CLEAR_MID = _update("mid", clear=[{"field": "input"}])
_MID_READS_GAS = "the node 'mid' would read 'gas' as its input where it read 'aside'"
_COAL_READS_GAS = "the node 'coal' would read 'gas' as its input where it read 'mid'"


@pytest.mark.parametrize("is_renamed_first", [True, False])
@pytest.mark.parametrize(
    ("operations", "outcome"),
    [
        pytest.param([_remove("aside")], _MID_READS_GAS, id="removed"),
        pytest.param([_remove("aside"), _remove("mid")], _COAL_READS_GAS, id="both"),
        pytest.param([_remove("mid"), _remove("aside")], _COAL_READS_GAS, id="both-reversed"),
        pytest.param(
            [_remove("aside"), _update("coal", new_id="coal-2")], _MID_READS_GAS, id="rename"
        ),
        pytest.param([_remove("aside"), _KEEP], "the call 'mid' stood below a node", id="keep"),
        pytest.param(
            [_remove("aside"), _CLEAR_MID],
            {"mid": (_build_read("aside"), _build_read("gas"))},
            id="clear",
        ),
        pytest.param(
            [_remove("aside"), _CLEAR_MID, _remove("mid")],
            {"coal": (_build_read("mid"), _build_read("gas"))},
            id="clear-then-remove",
        ),
        pytest.param(
            [_remove("aside"), {**_KEEP, "readers": "follow"}],
            {"mid": (_build_read("aside"), _build_read("new"))},
            id="replace",
        ),
    ],
)
def test_a_call_in_a_function_left_with_no_input_needs_one_while_functions_are_renamed(
    call_tool: CallTool,
    operations: list[dict[str, Any]],
    outcome: str | dict[str, Any],
    is_renamed_first: bool,
) -> None:
    # Arrange
    stored = _store(_build_gap_in_a_function())
    grid = [{"name": "grid", "type": "Network", "renamed_from": "net"}]
    renames = [
        {"op": "update_function", "name": name, "new_name": f"new-{name}", "parameters": grid}
        for name in ("wrap", "outer")
    ]
    at = 0 if is_renamed_first else 1

    # Act
    result = _edit(call_tool, stored, *operations[:at], *renames, *operations[at:])

    # Assert
    if isinstance(outcome, str):
        assert _read_refusal(result).startswith(outcome)
    else:
        assert _read_rewired(_read_answer(result)) == outcome


@pytest.mark.parametrize(
    "operations",
    _list_orders(_update_function(parameters=[_OTHER, _NET, _COST]), _remove("pick")),
)
def test_an_if_at_the_top_of_a_function_hands_on_the_parameter_that_one_branch_takes(
    call_tool: CallTool, operations: list[dict[str, Any]]
) -> None:
    # Arrange
    then = Branch().add_step("inner", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
    otherwise = Branch().add_step(
        "named", set_marginal_cost, Var("other"), generator="gas", cost_per_mwh=1.0
    )
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("other", Network)
        .add_parameter("cost", float, default=10.0)
        .add_condition("pick", Var("cost") > 5.0, then=then, otherwise=otherwise)
        .add_step("raise-oil", set_marginal_cost, generator="oil", cost_per_mwh=1.0)
        .set_result(Output("raise-oil"))
    )
    stored = _store(_build_chain(body, other=Output("load")))

    # Act
    answer = _read_answer(_edit(call_tool, stored, *operations))

    # Assert
    assert _read_rewired(answer) == {"raise-oil": (_build_read("pick"), {"$param": "net"})}


def test_a_call_does_not_keep_an_input_that_it_took_unasked_once_the_parameter_moves_on(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    extra = {"name": "extra", "type": "Network"}
    take = _update_function(parameters=[extra, _NET, _COST])
    keep = {
        "op": "add_node",
        "node": _build_cost_node("wind"),
        "position": {"before": "first"},
        "readers": "keep",
    }
    give_back = _update_function(parameters=[_NET, extra, _COST])

    # Act
    refused = _edit(call_tool, stored, take, keep, give_back)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'first' would read 'load' as its argument 'extra' where it read nothing, and "
        "no operation names it"
    )


def test_a_first_node_does_not_take_a_new_parameter_for_one_that_the_edit_removed(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    remove = _update_function(parameters=[_COST])
    add_again = _update_function(parameters=[_NET, _COST])

    # Act
    refused = _edit(call_tool, stored, remove, add_again)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'raise-gas' would read 'net' of the function 'top-up' as its input where it "
        "read 'net (removed)' of the function 'top-up'"
    )


def test_a_result_set_before_its_function_is_renamed_is_reported(call_tool: CallTool) -> None:
    # Arrange
    stored = _store(_build_top_ups())
    give_back = _update_function(result=_build_read("raise-gas"))
    rename = _update_function(new_name="top-up-2")

    # Act
    answer = _read_answer(_edit(call_tool, stored, give_back, rename))

    # Assert
    assert {
        "function": "top-up-2",
        "read": "result",
        "was": _build_read("raise-coal"),
        "now": _build_read("raise-gas"),
    } in answer["rewired"]


_EXTRA = {"name": "extra", "type": "Network"}


def _build_net_cost_body() -> FunctionBody:
    return (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=Var("cost"))
        .set_result(Output("raise-gas"))
    )


def test_a_removed_call_whose_input_a_new_parameter_took_hands_on_no_network(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", _build_net_cost_body())
        .add_step("load", load, Var("base"))
        .add_step("mid", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_call("call", "top-up", Output("load"))
        .add_step("last", set_marginal_cost, generator="coal", cost_per_mwh=3.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    change = [_update_function(parameters=[_EXTRA, _NET, _COST]), _build_removal("call")]

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert "'last'" in _read_refusal(refused)
    state = _update("last", set={"input": _build_read("load")})
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    assert _get_node(answer["form"]["steps"], "last")["input"] == _build_read("load")


def test_a_call_pointed_at_another_function_takes_no_network_for_its_new_parameter(
    call_tool: CallTool,
) -> None:
    # Arrange
    scalar = FunctionBody().add_parameter("cost", float, default=10.0).set_result(Var("cost"))
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", _build_net_cost_body())
        .add_function("spare", scalar)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up")
        .add_step("save", save, Output("load"), as_new_version_of=Var("base"))
    )
    gain = {"op": "update_function", "name": "spare", "parameters": [_FRESH, _COST]}

    # Act
    refused = _edit(call_tool, stored, _update("first", set={"function": "spare"}), gain)

    # Assert
    assert "would give 'load' to the parameter 'fresh'" in _read_refusal(refused)


def test_a_call_set_to_the_function_it_calls_does_not_state_its_input(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_net_cost_body()))

    # Act
    refused = _edit(
        call_tool,
        stored,
        _update_function(parameters=[_EXTRA, _NET, _COST]),
        _update("first", set={"function": "top-up"}),
    )

    # Assert
    assert "would give 'mid' to the parameter 'extra'" in _read_refusal(refused)


def test_a_network_written_out_for_a_parameter_that_is_first_again_is_taken_back(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_top_ups())

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update_function(parameters=[_EXTRA, _NET, _COST]),
            _update_function(parameters=[_NET, _COST]),
        )
    )

    # Assert
    first = _get_node(answer["form"]["steps"], "first")
    assert ("input" in first, "arguments" in first) == (False, False)
    assert (answer["rewired"], answer["pinned"]) == ([], [])


def test_a_dropped_value_names_the_parameter_as_it_was_before_the_edit(
    call_tool: CallTool,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .add_step("raise-gas", set_marginal_cost, generator="gas", cost_per_mwh=5.0)
        .set_result(Output("raise-gas"))
    )
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("dear", float, default=90.0)
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", cost=40.0)
        .add_call("second", "top-up", cost=Var("dear"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    amount = {**_COST, "name": "amount", "renamed_from": "cost"}

    # Act
    answer = _read_answer(
        _edit(
            call_tool,
            stored,
            _update_function(parameters=[_NET, amount]),
            _update_function(parameters=[_NET]),
        )
    )

    # Assert
    assert answer["dropped"] == [{"node": "first", "parameter": "cost", "value": 40.0}]
    assert [read["read"] for read in answer["rewired"]] == [{"argument": "cost"}]


def _build_removal(node_id: str) -> dict[str, Any]:
    return {"op": "remove_node", "id": node_id}


def _build_kept_add(node_id: str, **position: str) -> dict[str, Any]:
    node = _build_cost_node(node_id)
    return {"op": "add_node", "node": node, "position": position, "readers": "keep"}


def test_a_removed_call_kept_below_a_new_node_hands_on_no_network_a_new_parameter_took(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store(_build_chain(_build_net_cost_body()))
    change = [
        _update_function(parameters=[_FRESH, _NET, _COST]),
        _build_kept_add("new", before="first"),
        _build_removal("first"),
    ]

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert "'save'" in _read_refusal(refused)
    state = _update("save", set={"input": _build_read("mid")})
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    assert _get_node(answer["form"]["steps"], "save")["input"] == _build_read("mid")


def test_a_call_kept_below_a_new_node_is_refused_when_its_new_function_gains_a_network(
    call_tool: CallTool,
) -> None:
    # Arrange
    scalar = FunctionBody().add_parameter("cost", float, default=10.0).set_result(Var("cost"))
    stored = _store(
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", _build_net_cost_body())
        .add_function("spare", scalar)
        .add_step("load", load, Var("base"))
        .add_step("mid", set_marginal_cost, generator="coal", cost_per_mwh=1.0)
        .add_call("first", "top-up")
        .add_step("save", save, Output("mid"), as_new_version_of=Var("base"))
    )
    change = [
        _build_kept_add("new", after="mid"),
        _update("first", set={"function": "spare"}),
        {"op": "update_function", "name": "spare", "parameters": [_FRESH, _COST]},
    ]

    # Act
    refused = _edit(call_tool, stored, *change)

    # Assert
    assert _read_refusal(refused).startswith(
        "the node 'first' would give 'new' to the parameter 'fresh' of the function 'spare'"
    )
    assert "set or clear the input of 'first'" in _read_text(refused)
    state = _update("first", set={"input": _build_read("new")})
    answer = _read_answer(_edit(call_tool, stored, *change, state))
    assert "input" not in _get_node(answer["form"]["steps"], "first")
    assert answer["rewired"] == [
        {"node": "first", "read": "input", "was": _build_read("mid"), "now": _build_read("new")}
    ]
