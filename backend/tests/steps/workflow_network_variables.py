from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import NetworkRef
from tz_ps_workflow import Output, Var, Workflow
from tz_ps_workflow.steps import load, save, solve

from tz_ps_conductor.dependencies import get_workflow_run_store

_PROJECT: Final = "Demo"
_NETWORK: Final = "short-of-supply"


@dataclass
class NetworkVariableContext:
    refusal: Exception | None = None


@pytest.fixture
def network_variable_context() -> NetworkVariableContext:
    return NetworkVariableContext()


def _build_one_solve(framework: str) -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework=framework)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


@when(
    parsers.parse(
        'the one-solve workflow, whose network variable "base" is a {framework} network, '
        "starts with the proving network"
    )
)
def _(network_variable_context: NetworkVariableContext, framework: str) -> None:
    workflow = _build_one_solve(framework)
    try:
        workflow.run(project=_PROJECT, base=NetworkRef(project=_PROJECT, name=_NETWORK))
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        network_variable_context.refusal = error


@when(parsers.parse('a workflow adds the variable "{name}" of the type NetworkRef'))
def _(network_variable_context: NetworkVariableContext, name: str) -> None:
    try:
        Workflow("one-solve").add_variable(name, NetworkRef)
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        network_variable_context.refusal = error


@then(
    parsers.parse(
        'the workflow call is refused with "{error_type}", with a message that names "{word}"'
    )
)
def _(network_variable_context: NetworkVariableContext, error_type: str, word: str) -> None:
    refusal = network_variable_context.refusal
    assert refusal is not None, "the workflow call was not refused"
    assert (type(refusal).__name__, word in str(refusal)) == (error_type, True), refusal


@then("the workflow run store holds no run")
def _() -> None:
    assert get_workflow_run_store().list() == []
