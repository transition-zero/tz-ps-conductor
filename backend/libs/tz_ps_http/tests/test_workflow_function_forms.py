from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.workflow_forms import WorkflowForm, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow

pytestmark = pytest.mark.usefixtures("registered_frameworks")

_ADD_GAS: dict[str, Any] = {
    "id": "add-gas",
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


def test_a_form_with_a_function_replays_into_a_module_that_defines_and_calls_it() -> None:
    # Act
    module = build_workflow(WorkflowForm.model_validate(_TOP_UP_GAS)).build_module()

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
    form = build_workflow_form(workflow._graph).model_dump(mode="json", exclude_unset=True)  # noqa: SLF001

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
        "id": "ping",
        "name": "ping",
        "parameters": [{"name": "net", "type": "Network"}],
        "steps": [{"kind": "call", "id": "to-pong", "function": "pong"}],
        "result": {"$output": "to-pong", "attributes": []},
    }
    called = {
        **calling,
        "id": "pong",
        "name": "pong",
        "steps": [{"kind": "call", "id": "to-ping", "function": "ping"}],
        "result": {"$output": "to-ping", "attributes": []},
    }
    form = {"name": "circle", "variables": [], "functions": [calling, called], "steps": []}

    # Act
    with pytest.raises(InvalidWorkflowError) as refused:
        build_workflow(WorkflowForm.model_validate(form))

    # Assert
    assert refused.value.location == "functions.0"
    assert "calls itself" in str(refused.value)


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
    with pytest.raises(InvalidWorkflowError) as refused:
        build_workflow(WorkflowForm.model_validate(form))

    # Assert
    assert refused.value.location == "steps.1"
    assert refused.value.step_id == "head-start"
