from __future__ import annotations

from enum import Enum
from pathlib import Path
from typing import cast

import pytest
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import Fuel, load
from tz_ps_workflow import (
    DuplicateVariableError,
    MalformedNameError,
    ReservedNameError,
    TypeMismatchError,
    UnsupportedValueError,
    UnsupportedVariableTypeError,
    Var,
    VariableOrderError,
    Workflow,
)

from tz_ps_conductor import Network


@pytest.mark.parametrize(
    "name", ["Raise-gas", "raise_gas", "raise gas", "-raise", "raise--gas", ""]
)
def test_a_workflow_refuses_a_malformed_name(name: str) -> None:
    with pytest.raises(MalformedNameError, match=repr(name)):
        Workflow(name)


@pytest.mark.parametrize("name", ["class", "lambda", "import"])
def test_a_workflow_refuses_a_name_that_is_a_python_keyword(name: str) -> None:
    with pytest.raises(ReservedNameError, match=repr(name)):
        Workflow(name)


def test_a_workflow_takes_a_name_the_editor_uses_for_a_route() -> None:
    """The refusal belongs where a stored name is made, which ``ProjectWorkflows.add``,
    ``copy`` and ``rename`` do: a module written under that name still reads back and still
    runs."""
    assert Workflow("new")._graph.name == "new"


@pytest.mark.parametrize("name", ["Base", "step-mw", "_base", "base_", "step__mw", "1base", ""])
def test_add_variable_refuses_a_malformed_name(name: str) -> None:
    with pytest.raises(MalformedNameError, match=repr(name)):
        Workflow("raise-gas").add_variable(name, float)


def test_add_variable_refuses_a_name_that_is_a_python_keyword() -> None:
    with pytest.raises(ReservedNameError, match="'class'"):
        Workflow("raise-gas").add_variable("class", int)


@pytest.mark.parametrize("name", ["solve_params", "project", "idempotency_key", "up_to"])
def test_add_variable_refuses_the_name_of_a_keyword_of_run(name: str) -> None:
    with pytest.raises(ReservedNameError, match=repr(name)):
        Workflow("raise-gas").add_variable(name, str)


def test_add_variable_refuses_a_name_the_workflow_already_holds() -> None:
    workflow = Workflow("raise-gas").add_variable("step_mw", float)

    with pytest.raises(DuplicateVariableError, match="'step_mw'"):
        workflow.add_variable("step_mw", int)


def test_add_variable_refuses_the_name_of_a_step_output_the_module_holds() -> None:
    workflow = (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )

    with pytest.raises(ReservedNameError, match="'load_output'"):
        workflow.add_variable("load_output", int)


@pytest.mark.parametrize("value_type", [list[int], dict, Network, object, type(None)], ids=repr)
def test_add_variable_refuses_a_type_a_variable_cannot_hold(value_type: type) -> None:
    with pytest.raises(UnsupportedVariableTypeError, match="'level'"):
        Workflow("raise-gas").add_variable("level", value_type)


def test_add_variable_refuses_an_enum_defined_in_main(notebook_cell: dict[str, object]) -> None:
    colour = cast(type[Enum], notebook_cell["Colour"])

    with pytest.raises(UnsupportedVariableTypeError, match="Colour"):
        Workflow("raise-gas").add_variable("colour", colour)


def test_add_variable_refuses_a_default_of_the_wrong_type() -> None:
    with pytest.raises(TypeMismatchError, match="'step_mw'"):
        Workflow("raise-gas").add_variable("step_mw", float, default="20")


@pytest.mark.parametrize(
    ("value_type", "default"), [(int, 2.0), (bool, 1), (float, True)], ids=["int", "bool", "float"]
)
def test_add_variable_refuses_a_default_only_a_lax_check_would_take(
    value_type: type, default: object
) -> None:
    with pytest.raises(TypeMismatchError, match="'level'"):
        Workflow("raise-gas").add_variable("level", value_type, default=default)


def test_add_variable_refuses_a_default_that_is_not_a_plain_value() -> None:
    with pytest.raises(UnsupportedValueError, match="'path'"):
        Workflow("raise-gas").add_variable("path", str, default=Path("gas.csv"))


def test_add_network_variable_writes_its_framework_and_its_default(tmp_path: Path) -> None:
    (
        Workflow("raise-gas")
        .add_network_variable(
            "base", framework="pypsa", default=NetworkRef(project="Demo", name="short")
        )
        .write(tmp_path / "raise_gas.py")
    )

    text = (tmp_path / "raise_gas.py").read_text(encoding="utf-8")
    assert (
        "def raise_gas(\n"
        '    base: Annotated[NetworkRef, OfFramework("pypsa")] = NetworkRef(project="Demo", '
        'name="short"),\n'
        ") -> None:\n"
    ) in text


def test_add_variable_refuses_a_variable_with_no_default_after_one_with_a_default() -> None:
    workflow = Workflow("raise-gas").add_variable("fuel", Fuel, default=Fuel.GAS)

    with pytest.raises(VariableOrderError, match="'base'.*'fuel'"):
        workflow.add_network_variable("base", framework="pypsa")
