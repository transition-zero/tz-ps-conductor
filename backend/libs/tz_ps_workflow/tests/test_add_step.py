from __future__ import annotations

import sys
import types
from collections.abc import Callable
from enum import Enum
from http import HTTPStatus
from pathlib import Path
from typing import cast

import pytest
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import (
    count_components,
    load,
    remove_components,
    set_description,
    set_marginal_cost,
    undecorated,
    update_component,
)
from tz_ps_workflow import (
    DuplicateStepError,
    MalformedNameError,
    MissingArgumentError,
    NotAStepError,
    Output,
    ReservedNameError,
    StepNotFoundError,
    TypeMismatchError,
    UnimportableStepError,
    UnknownArgumentError,
    UnsupportedValueError,
    Var,
    VariableNotFoundError,
    Workflow,
    step,
)

from tz_ps_composer import Network

_OTHER_STEPS = """\
from tz_ps_composer import Network
from tz_ps_workflow import step


@step(name="other.load", version=1)
def load(net: Network) -> Network:
    return net
"""


def _start_workflow() -> Workflow:
    return (
        Workflow("cheap-gas")
        .add_variable("base", NetworkRef)
        .add_variable("cost", float, default=35.0)
        .add_variable("plants", int, default=2)
        .add_step("load", load, Var("base"))
    )


def test_add_step_refuses_a_missing_argument() -> None:
    with pytest.raises(MissingArgumentError, match="'cost'.*'cost_per_mwh'"):
        _start_workflow().add_step("cost", set_marginal_cost, generator="gas")


def test_add_step_refuses_an_unknown_argument() -> None:
    with pytest.raises(UnknownArgumentError, match="'cost'.*'carrier'"):
        _start_workflow().add_step(
            "cost", set_marginal_cost, carrier="gas", generator="gas", cost_per_mwh=35.0
        )


def test_add_step_refuses_too_many_positional_arguments() -> None:
    with pytest.raises(UnknownArgumentError, match="'cost'.*positional"):
        _start_workflow().add_step("cost", set_marginal_cost, Output("load"), "gas", 35.0, 1.0)


def test_add_step_refuses_a_plain_value_of_the_wrong_type() -> None:
    with pytest.raises(TypeMismatchError, match="'cost'.*'cost_per_mwh'"):
        _start_workflow().add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh="35")


def test_add_step_refuses_a_value_that_its_annotation_would_convert() -> None:
    with pytest.raises(TypeMismatchError, match="'version'"):
        Workflow("direct").add_step("load", load, {"project": "Demo", "name": "short"})


def test_add_step_refuses_a_reference_of_the_wrong_type() -> None:
    with pytest.raises(TypeMismatchError, match="'count'.*'net'.*NetworkRef"):
        _start_workflow().add_step("count", count_components, Var("base"), "Generator")


def test_add_step_refuses_an_output_before_it_that_does_not_fit_its_first_parameter() -> None:
    workflow = _start_workflow().add_step("count", count_components, component_type="Generator")

    with pytest.raises(TypeMismatchError, match="'cost'.*'net'.*int"):
        workflow.add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=35.0)


def test_add_step_accepts_a_reference_whose_type_a_wider_parameter_holds() -> None:
    (
        _start_workflow()
        .add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=Var("plants"))
        .add_step(
            "fuel", update_component, component_type="Generator", name="gas", carrier=Var("cost")
        )
        .add_step("describe", set_description, description=Var("base"))
    )


def test_add_step_checks_each_value_of_a_variable_number_of_arguments() -> None:
    workflow = _start_workflow().add_step(
        "retire", remove_components, Output("load"), "Generator", "a", "b"
    )

    with pytest.raises(TypeMismatchError, match="'names'"):
        workflow.add_step("again", remove_components, Output("load"), "Generator", "c", 4)
    with pytest.raises(TypeMismatchError, match="'attributes'"):
        workflow.add_step(
            "update", update_component, component_type="Generator", name="a", p_nom=Var("base")
        )


def test_add_step_refuses_a_function_with_no_step_decorator() -> None:
    with pytest.raises(NotAStepError, match="'undecorated'"):
        _start_workflow().add_step("plain", undecorated)


def test_add_step_refuses_a_step_defined_in_main(notebook_cell: dict[str, object]) -> None:
    passthrough = cast(Callable[..., object], notebook_cell["passthrough"])

    with pytest.raises(UnimportableStepError, match="__main__"):
        _start_workflow().add_step("cell", passthrough)


def test_add_step_refuses_a_step_defined_inside_another_function() -> None:
    @step(name="testing.nested", version=1)
    def nested(net: Network) -> Network:
        return net

    with pytest.raises(UnimportableStepError, match="'nested'"):
        _start_workflow().add_step("nested", nested)


def test_add_step_refuses_an_output_of_a_step_the_workflow_does_not_hold() -> None:
    with pytest.raises(StepNotFoundError, match="'nowhere'"):
        _start_workflow().add_step("count", count_components, Output("nowhere"), "Generator")


def test_add_step_refuses_a_variable_the_workflow_does_not_hold() -> None:
    with pytest.raises(VariableNotFoundError, match="'nowhere'"):
        _start_workflow().add_step("load-again", load, Var("nowhere"))


def test_add_step_refuses_a_step_id_the_workflow_already_holds() -> None:
    with pytest.raises(DuplicateStepError, match="'load'"):
        _start_workflow().add_step("load", load, Var("base"))


@pytest.mark.parametrize(
    "step_id", ["Load", "load_net", "-load", "load-", "load--net", "1load", ""]
)
def test_add_step_refuses_a_malformed_step_id(step_id: str) -> None:
    with pytest.raises(MalformedNameError, match=repr(step_id)):
        _start_workflow().add_step(step_id, count_components, component_type="Generator")


class _Colour(Enum):
    RED = "red"


@pytest.mark.parametrize(
    "value",
    [
        NetworkRef(project="Demo", name="short"),
        {"gas", "coal"},
        float("inf"),
        float("nan"),
        [Var("cost")],
        Path("gas.csv"),
        _Colour.RED,
        HTTPStatus.OK,
    ],
    ids=["model", "set", "inf", "nan", "reference", "path", "test-module-enum", "stdlib-enum"],
)
def test_add_step_refuses_a_value_that_is_not_a_plain_value(value: object) -> None:
    with pytest.raises(UnsupportedValueError, match="'describe'"):
        _start_workflow().add_step("describe", set_description, description=value)


def test_add_step_refuses_an_enum_defined_in_main(notebook_cell: dict[str, object]) -> None:
    colour = cast(type[Enum], notebook_cell["Colour"])

    with pytest.raises(UnsupportedValueError, match="Colour"):
        _start_workflow().add_step("describe", set_description, description=colour["RED"])


def test_add_step_refuses_the_keyword_id() -> None:
    with pytest.raises(ReservedNameError, match="'id'"):
        _start_workflow().add_step(
            "update", update_component, component_type="Generator", name="gas", id="other"
        )


def test_add_step_refuses_a_keyword_that_is_not_a_python_name() -> None:
    attributes: dict[str, object] = {"p nom": 1.0}

    with pytest.raises(MalformedNameError, match="'p nom'"):
        _start_workflow().add_step(
            "update", update_component, component_type="Generator", name="gas", **attributes
        )


def _build_other_steps_module(monkeypatch: pytest.MonkeyPatch) -> types.ModuleType:
    module = types.ModuleType("other_steps")
    monkeypatch.setitem(sys.modules, "other_steps", module)
    exec(_OTHER_STEPS, module.__dict__)
    return module


def test_add_step_refuses_two_steps_that_the_module_would_import_under_one_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other = _build_other_steps_module(monkeypatch)

    with pytest.raises(ReservedNameError, match="'load'.*other_steps"):
        _start_workflow().add_step("other", other.load)


@pytest.mark.parametrize(
    ("workflow_name", "variable_name", "step_id"),
    [
        ("load", "base", "first"),
        ("cheap-gas", "load", "first"),
        ("cheap-gas", "first_output", "first"),
        ("first-output", "base", "first"),
    ],
)
def test_add_step_refuses_a_name_the_generated_module_already_holds(
    workflow_name: str, variable_name: str, step_id: str
) -> None:
    workflow = Workflow(workflow_name).add_variable(variable_name, NetworkRef)

    with pytest.raises(ReservedNameError):
        workflow.add_step(step_id, load, Var(variable_name))
