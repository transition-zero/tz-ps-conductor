from __future__ import annotations

import copy
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.workflow_forms import WorkflowForm, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_testing.workflow_steps import Fuel, Stage, get_fuel, get_stage, list_amounts, load
from tz_ps_workflow import Branch, Equal, FunctionBody, LoopBody, Output, Var, Workflow
from tz_ps_workflow.steps import OnInfeasible

from tz_ps_conductor import Network

pytestmark = pytest.mark.usefixtures("registered_frameworks")

_ADD_GAS: dict[str, Any] = {
    "name": "add-gas",
    "parameters": [
        {"name": "net", "type": "Network"},
        {"name": "mw", "type": "float", "default": 10},
    ],
    "steps": [
        {
            "kind": "step",
            "id": "add-gas-change",
            "step": "workflow.change",
            "keywords": {
                "component_type": "Generator",
                "name": "gas",
                "p_nom": {"$add": {"$param": "mw"}},
            },
        }
    ],
    "result": {"$output": "add-gas-change", "attributes": []},
}

_TOP_UP_GAS: dict[str, Any] = {
    "name": "top-up-gas",
    "variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}],
    "functions": [_ADD_GAS],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {"kind": "call", "id": "head-start", "function": "add-gas", "arguments": {"mw": 10}},
        {
            "kind": "loop_until",
            "id": "top-up-loop",
            "max_passes": 10,
            "on_limit": "stop",
            "body": [
                {
                    "kind": "step",
                    "id": "top-up-solve",
                    "step": "workflow.solve",
                    "keywords": {"on_infeasible": "continue"},
                },
                {
                    "kind": "finished_when",
                    "condition": {"$output": "top-up-solve", "attributes": ["is_feasible"]},
                    "value": {"$output": "top-up-solve", "attributes": ["network"]},
                },
                {
                    "kind": "call",
                    "id": "top-up",
                    "function": "add-gas",
                    "input": {"$loop_input": {}},
                    "arguments": {"mw": 20},
                },
            ],
        },
        {
            "kind": "step",
            "id": "save",
            "step": "workflow.save",
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}


def _write(workflow: Workflow, folder: Path) -> str:
    path = folder / "written.py"
    workflow.write(path)
    return path.read_text(encoding="utf-8")


def _refuse(form: dict[str, Any]) -> InvalidWorkflowError:
    with pytest.raises(InvalidWorkflowError) as refused:
        build_workflow(WorkflowForm.model_validate(form))
    return refused.value


def test_a_form_with_a_function_replays_into_a_module_that_defines_and_calls_it(
    tmp_path: Path,
) -> None:
    # Act
    module = _write(build_workflow(WorkflowForm.model_validate(_TOP_UP_GAS)), tmp_path)

    # Assert
    assert "def add_gas(net: Network, mw: float = 10.0) -> Network:" in module
    assert 'head_start_output = run_function(add_gas, load_output, mw=10.0, id="head-start")' in (
        module
    )
    assert 'top_up_output = run_function(add_gas, loop_input, mw=20.0, id="top-up")' in module


def test_a_workflow_with_a_function_reads_back_into_the_form_it_came_from() -> None:
    # Arrange
    workflow = build_workflow(WorkflowForm.model_validate(_TOP_UP_GAS))

    # Act
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Assert
    assert form["functions"][0]["steps"][0]["keywords"]["p_nom"] == {"$add": {"$param": "mw"}}
    assert form["functions"][0]["parameters"][1] == {"name": "mw", "type": "float", "default": 10.0}
    assert form["steps"][1] == {
        "kind": "call",
        "id": "head-start",
        "function": "add-gas",
        "arguments": {"mw": 10.0},
    }
    assert form["steps"][2]["body"][2]["input"] == {"$loop_input": {}}


def test_a_form_whose_functions_call_each_other_is_refused_at_the_function() -> None:
    # Arrange
    calling: dict[str, Any] = {
        "name": "ping",
        "parameters": [{"name": "net", "type": "Network"}],
        "steps": [{"kind": "call", "id": "to-pong", "function": "pong"}],
        "result": {"$output": "to-pong", "attributes": []},
    }
    called = {
        **calling,
        "name": "pong",
        "steps": [{"kind": "call", "id": "to-ping", "function": "ping"}],
        "result": {"$output": "to-ping", "attributes": []},
    }
    form = {"name": "circle", "variables": [], "functions": [calling, called], "steps": []}

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "functions.0"
    assert "calls itself" in str(refusal)


def test_a_call_that_gives_a_parameter_a_text_for_a_number_is_refused_at_the_call() -> None:
    # Arrange
    form = {
        **_TOP_UP_GAS,
        "steps": [
            _TOP_UP_GAS["steps"][0],
            {"kind": "call", "id": "head-start", "function": "add-gas", "arguments": {"mw": "ten"}},
        ],
    }

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location.startswith("steps.1")
    assert (refusal.step_id, refusal.parameter) == ("head-start", "mw")


def test_a_var_inside_a_function_is_refused_where_it_is() -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["functions"][0]["steps"][0]["keywords"]["p_nom"] = {"$add": {"$var": "mw"}}

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "functions.0.steps.0.keywords.p_nom"
    assert refusal.step_id == "add-gas-change"
    assert "$param" in str(refusal)


def test_a_param_outside_a_function_is_refused_where_it_is() -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["steps"][3]["keywords"]["as_new_version_of"] = {"$param": "base"}

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "steps.3.keywords.as_new_version_of"
    assert refusal.step_id == "save"


def test_a_function_listed_before_the_one_it_calls_is_stored_after_it() -> None:
    # Arrange
    outer: dict[str, Any] = {
        "name": "add-gas-twice",
        "parameters": [{"name": "net", "type": "Network"}],
        "steps": [
            {"kind": "call", "id": "first-top-up", "function": "add-gas"},
            {"kind": "call", "id": "second-top-up", "function": "add-gas"},
        ],
        "result": {"$output": "second-top-up", "attributes": []},
    }
    form = {**_TOP_UP_GAS, "functions": [outer, _ADD_GAS], "steps": _TOP_UP_GAS["steps"][:1]}

    # Act
    workflow = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001
    assert [function["name"] for function in read["functions"]] == ["add-gas", "add-gas-twice"]


def test_an_input_to_a_function_that_takes_no_network_first_is_refused_at_the_input() -> None:
    # Arrange
    plus: dict[str, Any] = {
        "name": "plus",
        "parameters": [{"name": "x", "type": "float"}],
        "steps": [],
        "result": {"$param": "x"},
    }
    form = {
        **_TOP_UP_GAS,
        "functions": [_ADD_GAS, plus],
        "steps": [
            *_TOP_UP_GAS["steps"][:2],
            {"kind": "call", "id": "p", "function": "plus", "input": 3.0},
        ],
    }

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "steps.2.input"
    assert (refusal.step_id, refusal.parameter) == ("p", None)


@pytest.mark.parametrize(
    "result",
    [12, {"$compare": {"left": {"$param": "mw"}, "operator": ">", "right": 1.0}}],
)
def test_a_result_that_names_no_value_of_the_function_is_refused_at_the_result(
    result: object,
) -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["functions"][0]["result"] = result

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "functions.0.result"


def test_a_call_that_gives_its_network_as_input_and_as_an_argument_is_refused_at_the_input() -> (
    None
):
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["steps"][1]["input"] = 3.0
    form["steps"][1]["arguments"]["net"] = {"$output": "load", "attributes": []}

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "steps.1.input"
    assert (refusal.step_id, refusal.parameter) == ("head-start", "net")


def test_a_call_with_a_null_input_is_refused_at_the_input_and_takes_no_preceding_network() -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["steps"][1]["input"] = None

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "steps.1.input"
    assert (refusal.step_id, refusal.parameter) == ("head-start", "net")


def test_a_refusal_inside_an_argument_names_the_parameter_alone() -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["functions"][0]["parameters"].insert(1, {"name": "flag", "type": "bool"})
    form["steps"].insert(
        1,
        {
            "kind": "step",
            "id": "find",
            "step": "testing.get_fuel_or_dispatch",
            "keywords": {"generator": "gas"},
        },
    )
    form["steps"][2]["arguments"]["flag"] = {
        "$compare": {
            "left": {"$output": "find", "attributes": []},
            "operator": "==",
            "right": "gas",
        }
    }

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "steps.2.arguments.flag.right"
    assert (refusal.step_id, refusal.parameter) == ("head-start", "flag")


def test_a_comparison_of_a_call_with_an_enum_member_replays_from_its_own_form() -> None:
    # Arrange
    pick = FunctionBody().add_parameter("policy", OnInfeasible).set_result(Var("policy"))
    workflow = (
        Workflow("picks")
        .add_function("pick", pick)
        .add_call("chosen", "pick", policy=OnInfeasible.CONTINUE)
        .add_condition(
            "is-continue",
            Equal(Output("chosen"), OnInfeasible.CONTINUE),
            then=Branch(),
            otherwise=Branch(),
        )
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


def test_a_comparison_of_a_call_that_returns_a_conditions_output_replays_from_its_own_form() -> (
    None
):
    # Arrange
    choose = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("first", get_fuel, Var("net"), generator="gas")
        .add_condition(
            "choose",
            Equal(Output("first"), Fuel.COAL),
            then=Branch().add_step("again", get_fuel, Var("net"), generator="wind"),
            otherwise=Branch().add_step("other", get_fuel, Var("net"), generator="solar"),
        )
        .set_result(Output("choose"))
    )
    workflow = (
        Workflow("picks")
        .add_network_variable("base", framework="pypsa")
        .add_function("pick", choose)
        .add_step("load", load, Var("base"))
        .add_call("picked", "pick")
        .add_condition(
            "is-coal",
            Equal(Output("picked"), Fuel.COAL),
            then=Branch(),
            otherwise=Branch(),
        )
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


def test_a_comparison_of_a_call_that_returns_a_condition_with_an_empty_branch_replays() -> None:
    # Arrange
    choose = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("first", get_fuel, Var("net"), generator="gas")
        .add_condition(
            "choose",
            Equal(Output("first"), Fuel.COAL),
            then=Branch(),
            otherwise=Branch().add_step("other", get_fuel, Var("net"), generator="solar"),
        )
        .set_result(Output("choose"))
    )
    workflow = (
        Workflow("picks")
        .add_network_variable("base", framework="pypsa")
        .add_function("pick", choose)
        .add_step("load", load, Var("base"))
        .add_call("picked", "pick")
        .add_condition(
            "is-coal",
            Equal(Output("picked"), Fuel.COAL),
            then=Branch(),
            otherwise=Branch(),
        )
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


def _add_loop_until(body: FunctionBody) -> FunctionBody:
    loop_body = (
        LoopBody()
        .add_step("again", get_fuel, Var("net"), generator="gas")
        .set_finished_when(Equal(Output("again"), Fuel.GAS), value=Output("again"))
    )
    return body.add_loop_until("settle", body=loop_body, max_passes=2)


def _add_for_each(body: FunctionBody) -> FunctionBody:
    loop_body = LoopBody().add_step("again", get_fuel, Var("net"), generator="gas")
    return body.add_step("amounts", list_amounts, Var("net"), amounts=[1.0]).add_for_each(
        "settle", start=Output("first"), items=Output("amounts"), body=loop_body
    )


@pytest.mark.parametrize("add_loop", [_add_loop_until, _add_for_each])
def test_a_comparison_of_a_call_that_returns_a_loops_output_replays_from_its_form(
    add_loop: Callable[[FunctionBody], FunctionBody],
) -> None:
    # Arrange
    started = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("first", get_fuel, Var("net"), generator="gas")
    )
    settle = add_loop(started).set_result(Output("settle"))
    workflow = (
        Workflow("settles")
        .add_network_variable("base", framework="pypsa")
        .add_function("settle-fuel", settle)
        .add_step("load", load, Var("base"))
        .add_call("settled", "settle-fuel")
        .add_condition(
            "is-gas",
            Equal(Output("settled"), Fuel.GAS),
            then=Branch(),
            otherwise=Branch(),
        )
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


def test_a_loop_that_starts_an_outer_loops_body_compares_with_an_enum_member_in_replay() -> None:
    # Arrange
    inner = (
        LoopBody()
        .add_step("again", get_fuel, Var("net"), generator="gas")
        .set_finished_when(Equal(Output("again"), Fuel.GAS), value=Output("again"))
    )
    outer = (
        LoopBody()
        .add_loop_until("inner", body=inner, max_passes=2)
        .set_finished_when(Equal(Output("inner"), Fuel.GAS), value=Output("inner"))
    )
    settle = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("first", get_fuel, Var("net"), generator="gas")
        .add_loop_until("outer", body=outer, max_passes=2)
        .set_result(Output("outer"))
    )
    workflow = (
        Workflow("settles")
        .add_network_variable("base", framework="pypsa")
        .add_function("settle-fuel", settle)
        .add_step("load", load, Var("base"))
        .add_call("settled", "settle-fuel")
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


def test_a_loop_after_a_finished_when_check_compares_with_a_plain_enum_member_in_replay() -> None:
    # Arrange
    inner = (
        LoopBody()
        .add_step("again", get_stage, Var("net"), generator="gas")
        .set_finished_when(Equal(Output("again"), Stage.FINAL), value=Output("again"))
    )
    outer = (
        LoopBody()
        .add_step("tag", get_stage, Var("net"), generator="gas")
        .set_finished_when(Equal(Output("tag"), Stage.FINAL), value=Output("tag"))
        .add_loop_until("inner", body=inner, max_passes=2)
        .add_condition(
            "is-final", Equal(Output("inner"), Stage.FINAL), then=Branch(), otherwise=Branch()
        )
    )
    settle = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("first", get_stage, Var("net"), generator="gas")
        .add_loop_until("outer", body=outer, max_passes=2)
        .set_result(Output("outer"))
    )
    workflow = (
        Workflow("settles")
        .add_network_variable("base", framework="pypsa")
        .add_function("settle-stage", settle)
        .add_step("load", load, Var("base"))
        .add_call("settled", "settle-stage")
    )
    form = build_workflow_form(workflow._graph).model_dump(mode="json")  # noqa: SLF001

    # Act
    replayed = build_workflow(WorkflowForm.model_validate(form))

    # Assert
    read = build_workflow_form(replayed._graph).model_dump(mode="json")  # noqa: SLF001
    assert read == form


@pytest.mark.parametrize("type_name", ["NetworkRef", "nowhere"])
def test_a_parameter_type_no_function_takes_is_refused_with_the_types_a_parameter_takes(
    type_name: str,
) -> None:
    # Arrange
    form = copy.deepcopy(_TOP_UP_GAS)
    form["functions"][0]["parameters"][1] = {"name": "mw", "type": type_name}

    # Act
    refusal = _refuse(form)

    # Assert
    assert refusal.location == "functions.0.parameters.1.type"
    assert "a parameter holds a Network, bool" in str(refusal)
