from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_testing import unreadable_default_steps
from tz_ps_workflow import (
    StepDescription,
    StepField,
    StepParameter,
    StepValueKind,
    StepValueType,
)
from tz_ps_workflow import list_steps as list_installed_steps

_UNEDITABLE_STEPS = """\
from tz_ps_workflow import step


@step(name="odd.shift", version=1)
def shift(value: complex) -> float:
    return abs(value)


@step(name="odd.add_many", version=1)
def add_many(values: tuple[float, ...]) -> float:
    return sum(values)


@step(name="odd.add_pair", version=1)
def add_pair(values: tuple[float, float]) -> float:
    return sum(values)


@step(name="odd.add_all", version=1)
def add_all(*values: float) -> float:
    return sum(values)


@step(name="odd.split", version=1)
def split(value: float) -> tuple[float, float]:
    return value, value
"""

_ODD_DEFAULT_STEPS = """\
from tz_ps_workflow import step

FACTORS = {"gas": 1.0}


@step(name="defaults.scale_all", version=1)
def scale_all(value: float, factors: dict[str, float] = FACTORS) -> float:
    return value * sum(factors.values())
"""


def _find_step(name: str) -> StepDescription:
    return next(step for step in list_installed_steps() if step.name == name)


def _find_parameter(step_name: str, parameter_name: str) -> StepParameter:
    return next(
        parameter
        for parameter in _find_step(step_name).parameters
        if parameter.name == parameter_name
    )


def _install(install_step_package: Callable[..., None], name: str, source: str) -> None:
    install_step_package(
        f"{name}-steps", {f"{name}_steps.steps": source}, {name: f"{name}_steps.steps"}
    )


@pytest.mark.inspects_code
def test_a_step_lists_its_network_reference_parameter_and_its_network_output() -> None:
    # Act
    load = _find_step("workflow.load")

    # Assert
    assert load.parameters == (
        StepParameter(
            name="version",
            type=StepValueType(kind=StepValueKind.NETWORK_REF),
            is_required=True,
            is_keyword_only=False,
        ),
    )
    assert load.output == StepValueType(kind=StepValueKind.NETWORK)


@pytest.mark.inspects_code
def test_the_double_star_parameter_of_change_is_an_attribute_changes_parameter() -> None:
    # Act
    attributes = _find_parameter("workflow.change", "attributes")

    # Assert
    assert attributes == StepParameter(
        name="attributes",
        type=StepValueType(kind=StepValueKind.ATTRIBUTE_CHANGES),
        is_required=False,
        is_keyword_only=True,
    )


@pytest.mark.inspects_code
def test_the_bound_of_change_constraint_is_one_bound_change() -> None:
    # Act
    bound = _find_parameter("workflow.update_constraint", "bound")

    # Assert
    assert bound.type == StepValueType(kind=StepValueKind.BOUND_CHANGE)


@pytest.mark.inspects_code
def test_an_enum_parameter_lists_its_allowed_values_and_its_default() -> None:
    # Act
    on_infeasible = _find_parameter("workflow.solve", "on_infeasible")

    # Assert
    assert on_infeasible == StepParameter(
        name="on_infeasible",
        type=StepValueType(kind=StepValueKind.ENUM, allowed_values=("fail", "continue")),
        is_required=False,
        is_keyword_only=False,
        has_default=True,
        default="fail",
    )


@pytest.mark.inspects_code
def test_a_parameter_that_takes_none_is_nullable_and_defaults_to_none() -> None:
    # Act
    params = _find_parameter("workflow.solve", "params")

    # Assert
    assert params == StepParameter(
        name="params",
        type=StepValueType(kind=StepValueKind.MAPPING, is_nullable=True),
        is_required=False,
        is_keyword_only=False,
        has_default=True,
        default=None,
    )


@pytest.mark.inspects_code
def test_a_model_parameter_lists_the_type_of_each_of_its_fields() -> None:
    # Act
    has_component = _find_parameter("workflow.check", "has_component")

    # Assert
    assert has_component.type == StepValueType(
        kind=StepValueKind.MODEL,
        fields=(
            StepField(name="component_type", type=StepValueType(kind=StepValueKind.STRING)),
            StepField(name="name", type=StepValueType(kind=StepValueKind.STRING)),
        ),
    )


@pytest.mark.inspects_code
def test_a_model_output_lists_the_type_of_each_of_its_fields() -> None:
    # Act
    solve = _find_step("workflow.solve")

    # Assert
    assert solve.output == StepValueType(
        kind=StepValueKind.MODEL,
        fields=(
            StepField(name="is_feasible", type=StepValueType(kind=StepValueKind.BOOLEAN)),
            StepField(
                name="detail", type=StepValueType(kind=StepValueKind.STRING, is_nullable=True)
            ),
            StepField(
                name="objective", type=StepValueType(kind=StepValueKind.NUMBER, is_nullable=True)
            ),
            StepField(name="run_id", type=StepValueType(kind=StepValueKind.STRING)),
            StepField(name="network", type=StepValueType(kind=StepValueKind.NETWORK)),
        ),
    )


@pytest.mark.inspects_code
def test_an_expression_parameter_is_an_expression_and_calculate_answers_a_number() -> None:
    # Act
    calculate = _find_step("workflow.calculate")

    # Assert
    assert _find_parameter("workflow.calculate", "expression").type == StepValueType(
        kind=StepValueKind.EXPRESSION
    )
    assert calculate.output == StepValueType(kind=StepValueKind.NUMBER)


@pytest.mark.inspects_code
def test_a_keyword_only_parameter_says_so() -> None:
    # Act
    save = _find_step("workflow.save")

    # Assert
    assert [
        (parameter.name, parameter.is_keyword_only, parameter.is_required)
        for parameter in save.parameters
    ] == [
        ("net", False, True),
        ("as_new_version_of", True, False),
        ("as_new_network", True, False),
        ("title", True, False),
    ]


@pytest.mark.inspects_code
def test_every_built_in_step_can_be_edited() -> None:
    # Act
    built_in = [step for step in list_installed_steps() if step.name.startswith("workflow.")]

    # Assert
    assert [step.name for step in built_in if not step.is_editable] == []


@pytest.mark.inspects_code
def test_a_step_whose_output_has_no_control_can_still_be_edited() -> None:
    # Act
    step = _find_step("workflow.list_years")

    # Assert
    assert step.output.kind is StepValueKind.UNKNOWN
    assert step.is_editable


@pytest.mark.inspects_code
def test_a_step_with_a_parameter_outside_the_vocabulary_cannot_be_edited(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "odd", _UNEDITABLE_STEPS)

    # Act
    shift = _find_step("odd.shift")

    # Assert
    assert shift.is_editable is False
    assert shift.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", ["odd.add_many", "odd.add_pair"])
def test_a_tuple_parameter_of_any_length_cannot_be_edited(
    install_step_package: Callable[..., None], name: str
) -> None:
    # Arrange
    _install(install_step_package, "odd", _UNEDITABLE_STEPS)

    # Act
    held = _find_step(name)

    # Assert
    assert held.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)
    assert held.is_editable is False


@pytest.mark.inspects_code
def test_a_fixed_length_tuple_output_keeps_its_members(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "odd", _UNEDITABLE_STEPS)

    # Act
    split = _find_step("odd.split")

    # Assert
    number = StepValueType(kind=StepValueKind.NUMBER)
    assert split.output == StepValueType(kind=StepValueKind.TUPLE, items=(number, number))
    assert split.is_editable is True


@pytest.mark.inspects_code
def test_a_star_parameter_cannot_be_edited(install_step_package: Callable[..., None]) -> None:
    # Arrange
    _install(install_step_package, "odd", _UNEDITABLE_STEPS)

    # Act
    add_all = _find_step("odd.add_all")

    # Assert
    assert add_all.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)
    assert add_all.is_editable is False


@pytest.mark.inspects_code
def test_a_mapping_default_is_kept_and_its_parameter_stays_a_mapping(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "defaults", _ODD_DEFAULT_STEPS)

    # Act
    factors = _find_parameter("defaults.scale_all", "factors")

    # Assert
    assert factors.type == StepValueType(kind=StepValueKind.MAPPING)
    assert (factors.has_default, factors.default) == (True, {"gas": 1.0})
    assert _find_step("defaults.scale_all").is_editable is True


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", unreadable_default_steps.UNREADABLE_STEPS)
def test_a_default_that_cannot_be_read_makes_its_parameter_unknown_and_leaves_the_rest_listed(
    install_step_package: Callable[..., None], name: str
) -> None:
    # Arrange
    _install(install_step_package, "unreadable", unreadable_default_steps.SOURCE)

    # Act
    held = _find_parameter(f"unreadable.{name}", "held")

    # Assert
    assert held.type == StepValueType(kind=StepValueKind.UNKNOWN)
    assert held.has_default is False
    assert _find_step(f"unreadable.{name}").is_editable is False
    assert _find_step("unreadable.readable").is_editable is True


@pytest.mark.inspects_code
@pytest.mark.parametrize(("levels", "is_kept"), [(64, True), (65, False)])
def test_a_default_nested_past_64_levels_is_unreadable(
    install_step_package: Callable[..., None], levels: int, is_kept: bool
) -> None:
    # Arrange
    source = f"""\
from pydantic import JsonValue
from tz_ps_workflow import step

NESTED: JsonValue = 1
for _ in range({levels}):
    NESTED = {{"a": NESTED}}


@step(name="nested.deep", version=1)
def deep(value: float, held: dict[str, JsonValue] = NESTED) -> float:
    return value
"""
    _install(install_step_package, "nested", source)

    # Act
    held = _find_parameter("nested.deep", "held")

    # Assert
    assert held.has_default is is_kept
    assert held.type.kind is (StepValueKind.MAPPING if is_kept else StepValueKind.UNKNOWN)


@pytest.mark.inspects_code
def test_a_default_that_cannot_be_read_does_not_make_the_parameter_required(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "unreadable", unreadable_default_steps.SOURCE)

    # Act
    held = _find_parameter("unreadable.surrogate", "held")

    # Assert
    assert held.is_required is False


_HARD_DEFAULT_STEPS = """\
from tz_ps_workflow import step
from tz_ps_workflow.steps import ComponentId

HAS_GAS = ComponentId(component_type="Generator", name="gas")


@step(name="hard.check", version=1)
def check(value: float, has_component: ComponentId = HAS_GAS) -> float:
    return value
"""

_ANNOTATED_STEPS = """\
from typing import Annotated

from pydantic import BaseModel, ConfigDict
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="marked.count", version=1)
def count(value: float, limit: Annotated[int, "units"] | None = None) -> float:
    return value


@step(name="marked.weigh", version=1)
def weigh(value: float, weights: dict[str, complex] | None = None) -> float:
    return value


@step(name="marked.pool", version=1)
def pool(value: float, networks: dict[str, Network] | None = None) -> float:
    return value


@step(name="marked.gather", version=1)
def gather(value: float, networks: list[Network]) -> float:
    return value


class Holder(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True)

    net: Network


@step(name="marked.hold", version=1)
def hold(value: float, holder: Holder) -> float:
    return value
"""


@pytest.mark.inspects_code
def test_a_model_default_is_read_as_its_written_fields(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "hard", _HARD_DEFAULT_STEPS)

    # Act
    has_component = _find_parameter("hard.check", "has_component")

    # Assert
    assert has_component.default == {"component_type": "Generator", "name": "gas"}
    assert _find_step("hard.check").is_editable is True


@pytest.mark.inspects_code
def test_a_nullable_marked_type_keeps_its_kind(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    # Act
    limit = _find_parameter("marked.count", "limit")

    # Assert
    assert limit.type == StepValueType(kind=StepValueKind.INTEGER, is_nullable=True)


@pytest.mark.inspects_code
def test_a_mapping_of_values_no_json_control_can_give_is_unknown(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    # Act
    weights = _find_parameter("marked.weigh", "weights")

    # Assert
    assert weights.type.kind is StepValueKind.UNKNOWN
    assert _find_step("marked.weigh").is_editable is False


@pytest.mark.inspects_code
def test_a_mapping_of_networks_is_unknown_and_its_step_cannot_be_edited(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    # Act
    networks = _find_parameter("marked.pool", "networks")

    # Assert
    assert networks.type.kind is StepValueKind.UNKNOWN
    assert _find_step("marked.pool").is_editable is False


@pytest.mark.inspects_code
@pytest.mark.parametrize(("name", "parameter"), [("gather", "networks"), ("hold", "holder")])
def test_a_network_held_in_a_list_or_a_model_is_unknown_and_its_step_cannot_be_edited(
    install_step_package: Callable[..., None], name: str, parameter: str
) -> None:
    # Arrange
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    # Act
    held = _find_parameter(f"marked.{name}", parameter)

    # Assert
    assert held.type.kind is StepValueKind.UNKNOWN
    assert _find_step(f"marked.{name}").is_editable is False


@pytest.mark.inspects_code
def test_an_expression_marked_outside_a_nullable_type_is_a_nullable_expression(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    source = """\
from typing import Annotated

from tz_ps_workflow import step
from tz_ps_workflow._expressions import OneNumberOver


@step(name="marked.bound", version=1)
def bound(value: float, limit: Annotated[str | None, OneNumberOver("net")] = None) -> float:
    return value
"""
    _install(install_step_package, "marked", source)

    # Act
    limit = _find_parameter("marked.bound", "limit")

    # Assert
    assert limit.type == StepValueType(kind=StepValueKind.EXPRESSION, is_nullable=True)


@pytest.mark.inspects_code
def test_the_registry_reads_no_signature_until_a_caller_asks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr("tz_ps_workflow._registry._discovered", None)
    step = _find_step("workflow.calculate")

    # Act
    cached_before = "signature" in step.__dict__
    _ = step.is_editable

    # Assert
    assert not cached_before
    assert "signature" in step.__dict__


@pytest.mark.inspects_code
def test_a_nullable_expression_parameter_is_a_nullable_expression(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    source = """\
from typing import Annotated

from tz_ps_workflow import step
from tz_ps_workflow._expressions import OneNumberOver


@step(name="marked.cap", version=1)
def cap(value: float, limit: Annotated[str, OneNumberOver("net")] | None = None) -> float:
    return value
"""
    _install(install_step_package, "marked", source)

    # Act
    limit = _find_parameter("marked.cap", "limit")

    # Assert
    assert limit.type == StepValueType(kind=StepValueKind.EXPRESSION, is_nullable=True)


@pytest.mark.inspects_code
def test_a_default_whose_shared_children_expand_exponentially_is_left_unread(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    source = """\
from pydantic import JsonValue
from tz_ps_workflow import step

WIDE: JsonValue = 0
for _ in range(30):
    WIDE = {"left": WIDE, "right": WIDE}


@step(name="wide.fan", version=1)
def fan(value: float, held: dict[str, JsonValue] = WIDE) -> float:
    return value
"""
    _install(install_step_package, "wide", source)

    # Act
    held = _find_parameter("wide.fan", "held")

    # Assert
    assert held.type.kind is StepValueKind.UNKNOWN
    assert (held.has_default, held.default) == (False, None)
