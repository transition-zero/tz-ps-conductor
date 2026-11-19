from __future__ import annotations

import functools
import re
import threading
import types
from collections.abc import Callable
from enum import Enum
from http import HTTPStatus
from pathlib import Path
from typing import cast

import pytest
from tz_ps_models import AuthoringStep
from tz_ps_testing.workflow_steps import (
    build_unchanged_network,
    calculate_component_count,
    load,
    remove_components,
    save,
    set_component_values,
    set_description,
    set_marginal_cost,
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
    UnresolvedAnnotationError,
    UnsupportedValueError,
    Var,
    VariableNotFoundError,
    Workflow,
    step,
)
from tz_ps_workflow._graph import StepCall, WorkflowGraph
from tz_ps_workflow._scopes import Scope, TypedValue
from tz_ps_workflow._types import find_field_type

from tz_ps_conductor import Network

_OTHER_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="other.load", version=1)
def load(net: Network) -> Network:
    return net
"""


_HIDDEN_STEPS = """\
from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_workflow import step

if TYPE_CHECKING:
    from tz_ps_conductor import Network


@step(name="hidden.passthrough", version=1)
def passthrough(net: Network) -> Network:
    return net
"""

_HIDDEN_FIELD_STEPS = """\
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from decimal import Decimal


@dataclass(frozen=True)
class Report:
    cost: float
    exact: Decimal
"""

_PROTOCOL_STEPS = """\
from typing import Protocol

from tz_ps_conductor import Network
from tz_ps_workflow import step


class Priced(Protocol):
    def read_price(self) -> float: ...


@step(name="protocol.set_price", version=1)
def set_price(net: Network, price: Priced) -> Network:
    return net
"""

_ENUM_STEPS = """\
from enum import Enum, Flag, auto

from tz_ps_conductor import Network
from tz_ps_workflow import step


class Season(Flag):
    SUMMER = auto()
    WINTER = auto()


Odd = Enum("Odd", {"not valid": 1, "class": 2})


class Level(Enum):
    LOW = 1

    @classmethod
    def _missing_(cls, value):
        unlisted = object.__new__(cls)
        unlisted._name_ = "HIGH"
        unlisted._value_ = value
        return unlisted


@step(name="enums.describe", version=1)
def describe(net: Network, label: object) -> Network:
    return net
"""


_CONSTRAINED_STEPS = """\
from typing import Annotated

from pydantic import Field

from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="constrained.set_positive", version=1)
def set_positive(net: Network, cost: Annotated[float, Field(gt=0)]) -> Network:
    return net


@step(name="constrained.find_cost", version=1)
def find_cost(net: Network) -> Annotated[float, Field(gt=0)]:
    return 1.0


@step(name="constrained.set_positive_costs", version=1)
def set_positive_costs(net: Network, costs: list[Annotated[float, Field(gt=0)]]) -> Network:
    return net


@step(name="constrained.find_costs", version=1)
def find_costs(net: Network) -> list[Annotated[float, Field(gt=0)]]:
    return [1.0]


@step(name="constrained.set_costs", version=1)
def set_costs(net: Network, costs: list[float]) -> Network:
    return net


@step(name="constrained.find_plain_costs", version=1)
def find_plain_costs(net: Network) -> list[float]:
    return [1.0]
"""


class _CallableStep:
    def __call__(self, net: Network) -> Network:
        return net


def _start_workflow() -> Workflow:
    return (
        Workflow("cheap-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("cost", float, default=35.0)
        .add_variable("plants", int, default=2)
        .add_step("load", load, Var("base"))
    )


def test_add_step_refuses_a_missing_argument() -> None:
    with pytest.raises(MissingArgumentError, match="'cost'.*'cost_per_mwh'"):
        _start_workflow().add_step("cost", set_marginal_cost, generator="gas")


def test_a_missing_argument_names_the_step_and_the_parameter() -> None:
    with pytest.raises(MissingArgumentError) as refused:
        _start_workflow().add_step("cost", set_marginal_cost, generator="gas")

    assert (refused.value.step_id, refused.value.parameter) == ("cost", "cost_per_mwh")


def test_add_step_refuses_an_unknown_argument() -> None:
    with pytest.raises(UnknownArgumentError, match="'cost'.*'carrier'"):
        _start_workflow().add_step(
            "cost", set_marginal_cost, carrier="gas", generator="gas", cost_per_mwh=35.0
        )


def test_add_step_refuses_too_many_positional_arguments() -> None:
    with pytest.raises(UnknownArgumentError, match="'cost'.*positional"):
        _start_workflow().add_step("cost", set_marginal_cost, Output("load"), "gas", 35.0, 1.0)


@pytest.mark.parametrize(
    ("function_name", "arguments", "keyword", "clash"),
    [
        ("add", (Var("start"),), "value", "a positional-only parameter"),
        ("add_to_one", (), "value", "a positional-only parameter"),
        ("add_count", (Var("start"), "gas"), "names", "a * parameter"),
        ("add_count", (Var("start"),), "names", "a * parameter"),
    ],
    ids=[
        "a positional-only parameter",
        "a positional-only parameter that keeps its default",
        "a * parameter with members",
        "a * parameter with no members",
    ],
)
def test_add_step_refuses_a_keyword_with_the_name_of_a_parameter_that_takes_no_keyword(
    keywordless_steps: types.ModuleType,
    function_name: str,
    arguments: tuple[object, ...],
    keyword: str,
    clash: str,
) -> None:
    # Arrange
    workflow = Workflow("keywordless").add_variable("start", float)
    function = getattr(keywordless_steps, function_name)
    message = f"the keyword {keyword!r} is also the name of {clash}, so no one name holds"

    # Act and assert
    with pytest.raises(UnknownArgumentError, match=re.escape(message)):
        workflow.add_step("first", function, *arguments, **{keyword: 2.0})


def test_add_step_refuses_a_plain_value_of_the_wrong_type() -> None:
    with pytest.raises(TypeMismatchError, match="'cost'.*'cost_per_mwh'"):
        _start_workflow().add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh="35")


def test_add_step_refuses_a_value_that_its_annotation_would_convert() -> None:
    with pytest.raises(TypeMismatchError, match="'version'"):
        Workflow("direct").add_step("load", load, {"project": "Demo", "name": "short"})


def test_add_step_refuses_a_reference_of_the_wrong_type() -> None:
    with pytest.raises(TypeMismatchError, match="'count'.*'net'.*NetworkRef"):
        _start_workflow().add_step("count", calculate_component_count, Var("base"), "Generator")


def test_add_step_refuses_an_output_before_it_that_does_not_fit_its_first_parameter() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    )

    with pytest.raises(TypeMismatchError, match="'cost'.*'net'.*int"):
        workflow.add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=35.0)


def test_add_step_accepts_a_reference_whose_type_a_wider_parameter_holds() -> None:
    (
        _start_workflow()
        .add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=Var("plants"))
        .add_step(
            "fuel",
            set_component_values,
            component_type="Generator",
            name="gas",
            carrier=Var("cost"),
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
            "update", set_component_values, component_type="Generator", name="a", p_nom=Var("base")
        )


def test_add_step_refuses_a_function_with_no_step_decorator() -> None:
    with pytest.raises(NotAStepError, match="'build_unchanged_network'"):
        _start_workflow().add_step("plain", build_unchanged_network)


@pytest.mark.parametrize(
    "function",
    [functools.partial(set_marginal_cost, generator="gas"), _CallableStep()],
    ids=["partial", "callable-object"],
)
def test_add_step_refuses_a_callable_that_is_not_a_step_function(
    function: Callable[..., object],
) -> None:
    with pytest.raises(NotAStepError, match="no @step"):
        _start_workflow().add_step("cost", function)


def test_add_step_refuses_a_step_whose_annotation_python_cannot_resolve(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    hidden = build_step_module("hidden_steps", _HIDDEN_STEPS)

    with pytest.raises(UnresolvedAnnotationError, match="'passthrough'.*Network"):
        _start_workflow().add_step("hidden", hidden.passthrough)


def test_a_dataclass_field_whose_annotation_python_cannot_resolve_is_refused(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    # A step cannot return a dataclass, but a loop's LoopResult is one.
    hidden = build_step_module("hidden_field_steps", _HIDDEN_FIELD_STEPS)

    with pytest.raises(UnresolvedAnnotationError, match="'Report'.*Decimal"):
        find_field_type(hidden.Report, "cost")


def test_a_scope_names_the_place_that_reads_an_output_field_python_cannot_resolve(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    hidden = build_step_module("hidden_field_place_steps", _HIDDEN_FIELD_STEPS)
    scope = Scope(WorkflowGraph("cheap-gas")).build_with_output("report", TypedValue(hidden.Report))
    place = "step 'cost', argument 'cost_per_mwh'"
    expected = re.escape(f"{place} reads Output('report').cost, but")

    with pytest.raises(UnresolvedAnnotationError, match=expected):
        scope.get_reference_type(Output("report").cost, place)


def test_add_step_refuses_a_value_for_an_annotation_pydantic_cannot_check(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    priced = build_step_module("protocol_steps", _PROTOCOL_STEPS)

    with pytest.raises(TypeMismatchError, match="'price'.*Priced"):
        _start_workflow().add_step("price", priced.set_price, price=3.0)


def test_add_step_refuses_a_value_outside_the_constraint_of_its_annotation(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    constrained = build_step_module("constrained_steps", _CONSTRAINED_STEPS)

    with pytest.raises(TypeMismatchError, match="'positive'.*'cost'.*-5.0"):
        _start_workflow().add_step("positive", constrained.set_positive, cost=-5.0)


def test_add_step_accepts_a_value_and_a_reference_for_a_constrained_annotation(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    constrained = build_step_module("constrained_steps", _CONSTRAINED_STEPS)

    (
        _start_workflow()
        .add_step("positive", constrained.set_positive, cost=5.0)
        .add_step("again", constrained.set_positive, cost=Var("cost"))
        .add_step("find", constrained.find_cost, Output("load"))
        .add_step("cost", set_marginal_cost, Output("load"), "gas", cost_per_mwh=Output("find"))
    )


def test_add_step_accepts_a_reference_whose_constraint_is_inside_a_generic(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    constrained = build_step_module("constrained_steps", _CONSTRAINED_STEPS)

    (
        _start_workflow()
        .add_step("plain", constrained.find_plain_costs, Output("load"))
        .add_step("positive", constrained.set_positive_costs, Output("load"), Output("plain"))
        .add_step("find", constrained.find_costs, Output("load"))
        .add_step("costs", constrained.set_costs, Output("load"), Output("find"))
    )


def test_add_step_refuses_a_value_only_a_lax_check_would_take() -> None:
    with pytest.raises(TypeMismatchError, match="'attributes'.*True"):
        _start_workflow().add_step(
            "update", set_component_values, component_type="Generator", name="gas", p_nom=True
        )


def _build_enum_member(enums: types.ModuleType, label: str) -> object:
    members: dict[str, object] = {
        "flag-combination": enums.Season.SUMMER | enums.Season.WINTER,
        "zero-flag": enums.Season(0),
        "name-with-a-space": enums.Odd["not valid"],
        "name-that-is-a-keyword": enums.Odd["class"],
        "unlisted-member": enums.Level(5),
    }
    return members[label]


@pytest.mark.parametrize(
    "label",
    [
        "flag-combination",
        "zero-flag",
        "name-with-a-space",
        "name-that-is-a-keyword",
        "unlisted-member",
    ],
)
def test_add_step_refuses_an_enum_member_the_module_cannot_write(
    build_step_module: Callable[[str, str], types.ModuleType], label: str
) -> None:
    member = _build_enum_member(build_step_module("enum_steps", _ENUM_STEPS), label)

    with pytest.raises(UnsupportedValueError, match="'describe'"):
        _start_workflow().add_step("describe", set_description, description=member)


def test_add_step_accepts_one_member_of_a_flag(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    enums = build_step_module("enum_steps", _ENUM_STEPS)

    _start_workflow().add_step("describe", set_description, description=enums.Season.SUMMER)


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
        _start_workflow().add_step(
            "count", calculate_component_count, Output("nowhere"), "Generator"
        )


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
        _start_workflow().add_step(step_id, calculate_component_count, component_type="Generator")


class _Colour(Enum):
    RED = "red"


@pytest.mark.parametrize(
    "value",
    [
        AuthoringStep(workflow_run_id="run-1", step_key="save"),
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
            "update", set_component_values, component_type="Generator", name="gas", id="other"
        )


def test_add_step_refuses_a_keyword_that_is_not_a_python_name() -> None:
    attributes: dict[str, object] = {"p nom": 1.0}

    with pytest.raises(MalformedNameError, match="'p nom'"):
        _start_workflow().add_step(
            "update", set_component_values, component_type="Generator", name="gas", **attributes
        )


def test_a_value_changed_after_add_step_leaves_the_workflow_as_it_was(tmp_path: Path) -> None:
    descriptions = ["first"]
    workflow = _start_workflow().add_step("describe", set_description, description=descriptions)

    descriptions.append("second")
    workflow.write(tmp_path / "cheap_gas.py")

    assert 'description=["first"]' in (tmp_path / "cheap_gas.py").read_text(encoding="utf-8")


def test_add_step_refuses_two_steps_that_the_module_would_import_under_one_name(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    other = build_step_module("other_steps", _OTHER_STEPS)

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
    workflow = Workflow(workflow_name).add_network_variable(variable_name, framework="pypsa")

    with pytest.raises(ReservedNameError):
        workflow.add_step(step_id, load, Var(variable_name))


def test_add_step_keeps_its_own_copy_of_a_list_argument() -> None:
    # Arrange
    descriptions: list[object] = ["gas", 1]
    workflow = _start_workflow().add_step("describe", set_description, description=descriptions)
    copied = workflow.copy()

    # Act
    descriptions.append(object())

    # Assert
    assert _get_last_keywords(workflow) == (("description", ["gas", 1]),)
    assert _get_last_keywords(copied) == (("description", ["gas", 1]),)


def _get_last_keywords(workflow: Workflow) -> tuple[tuple[str, object], ...]:
    last = workflow._graph.steps[-1]
    assert isinstance(last, StepCall)
    return last.keywords


class _CopiesToAnInt:
    def __deepcopy__(self, memo: dict[int, object]) -> int:
        return 1


@pytest.mark.parametrize(
    "value",
    [threading.Lock(), [threading.Lock()], _CopiesToAnInt()],
    ids=["uncopyable", "uncopyable-in-a-list", "copies-to-a-plain-value"],
)
def test_add_step_refuses_a_value_before_it_copies_it(value: object) -> None:
    with pytest.raises(UnsupportedValueError, match="'describe'"):
        _start_workflow().add_step("describe", set_description, description=value)


def test_a_step_function_used_by_two_steps_is_one_import(tmp_path: Path) -> None:
    (
        _start_workflow()
        .add_step("first", save, title="first")
        .add_step("second", save, Output("load"), title="second")
        .write(tmp_path / "cheap_gas.py")
    )

    assert "import load, save\n" in (tmp_path / "cheap_gas.py").read_text(encoding="utf-8")
