from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_workflow import (
    StepDescription,
    StepField,
    StepParameter,
    StepValueKind,
    StepValueType,
    _step_types,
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
"""

_ODD_DEFAULT_STEPS = """\
from tz_ps_workflow import step

FACTORS = {"gas": 1.0}
BEYOND_A_FLOAT = 10**1000


@step(name="defaults.scale_all", version=1)
def scale_all(value: float, factors: dict[str, float] = FACTORS) -> float:
    return value * sum(factors.values())


@step(name="defaults.count_up", version=1)
def count_up(value: float, limit: int = BEYOND_A_FLOAT) -> float:
    return min(value, float(limit))
"""


def _find_step(name: str) -> StepDescription:
    return next(step for step in list_installed_steps() if step.name == name)


def _find_parameter(step_name: str, parameter_name: str) -> StepParameter:
    return next(
        parameter
        for parameter in _find_step(step_name).parameters
        if parameter.name == parameter_name
    )


def test_a_step_lists_its_network_reference_parameter_and_its_network_output() -> None:
    load = _find_step("workflow.load")

    assert load.parameters == (
        StepParameter(
            name="version",
            type=StepValueType(kind=StepValueKind.NETWORK_REF),
            is_required=True,
            is_keyword_only=False,
        ),
    )
    assert load.output == StepValueType(kind=StepValueKind.NETWORK)


def test_the_double_star_parameter_of_change_is_an_attribute_changes_parameter() -> None:
    attributes = _find_parameter("workflow.change", "attributes")

    assert attributes == StepParameter(
        name="attributes",
        type=StepValueType(kind=StepValueKind.ATTRIBUTE_CHANGES),
        is_required=False,
        is_keyword_only=True,
    )


def test_the_bound_of_change_constraint_is_one_bound_change() -> None:
    bound = _find_parameter("workflow.update_constraint", "bound")

    assert bound.type == StepValueType(kind=StepValueKind.BOUND_CHANGE)


def test_an_enum_parameter_lists_its_allowed_values_and_its_default() -> None:
    on_infeasible = _find_parameter("workflow.solve", "on_infeasible")

    assert on_infeasible == StepParameter(
        name="on_infeasible",
        type=StepValueType(kind=StepValueKind.ENUM, allowed_values=("fail", "continue")),
        is_required=False,
        is_keyword_only=False,
        has_default=True,
        default="fail",
    )


def test_a_parameter_that_takes_none_is_optional_and_defaults_to_none() -> None:
    params = _find_parameter("workflow.solve", "params")

    assert params == StepParameter(
        name="params",
        type=StepValueType(kind=StepValueKind.MAPPING, is_optional=True),
        is_required=False,
        is_keyword_only=False,
        has_default=True,
        default=None,
    )


def test_a_model_parameter_lists_the_type_of_each_of_its_fields() -> None:
    has_component = _find_parameter("workflow.check", "has_component")

    assert has_component.type == StepValueType(
        kind=StepValueKind.MODEL,
        fields=(
            StepField(name="component_type", type=StepValueType(kind=StepValueKind.STRING)),
            StepField(name="name", type=StepValueType(kind=StepValueKind.STRING)),
        ),
    )


def test_a_model_output_lists_the_type_of_each_of_its_fields() -> None:
    solve = _find_step("workflow.solve")

    assert solve.output == StepValueType(
        kind=StepValueKind.MODEL,
        fields=(
            StepField(name="is_feasible", type=StepValueType(kind=StepValueKind.BOOLEAN)),
            StepField(
                name="detail", type=StepValueType(kind=StepValueKind.STRING, is_optional=True)
            ),
            StepField(
                name="objective", type=StepValueType(kind=StepValueKind.NUMBER, is_optional=True)
            ),
            StepField(name="run_id", type=StepValueType(kind=StepValueKind.STRING)),
            StepField(name="network", type=StepValueType(kind=StepValueKind.NETWORK)),
        ),
    )


def test_an_expression_parameter_is_an_expression_and_calculate_answers_a_number() -> None:
    calculate = _find_step("workflow.calculate")

    assert _find_parameter("workflow.calculate", "expression").type == StepValueType(
        kind=StepValueKind.EXPRESSION
    )
    assert calculate.output == StepValueType(kind=StepValueKind.NUMBER)


def test_a_keyword_only_parameter_says_so() -> None:
    save = _find_step("workflow.save")

    assert [
        (parameter.name, parameter.is_keyword_only, parameter.is_required)
        for parameter in save.parameters
    ] == [
        ("net", False, True),
        ("as_new_version_of", True, False),
        ("as_new_network", True, False),
        ("title", True, False),
    ]


# A list, a tuple and a `**keywords` parameter are outside the step vocabulary of #1986,
# so the editor lists these three steps and cannot build a call to one.
_STEPS_OUTSIDE_THE_VOCABULARY = ["workflow.collect", "workflow.list_years", "workflow.read_results"]


def test_every_built_in_step_can_be_edited() -> None:
    built_in = [step for step in list_installed_steps() if step.name.startswith("workflow.")]

    assert sorted(step.name for step in built_in if not step.is_editable) == sorted(
        _STEPS_OUTSIDE_THE_VOCABULARY
    )


def test_a_step_whose_output_has_no_control_can_still_be_edited() -> None:
    step = _find_step("workflow.list_years")

    assert step.output.kind is StepValueKind.UNKNOWN
    assert step.is_editable


def test_a_step_with_a_parameter_outside_the_vocabulary_cannot_be_edited(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "odd-steps", {"odd_steps.steps": _UNEDITABLE_STEPS}, {"odd": "odd_steps.steps"}
    )

    shift = _find_step("odd.shift")

    assert shift.is_editable is False
    assert shift.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)


def test_a_tuple_of_any_length_cannot_be_edited(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "odd-steps", {"odd_steps.steps": _UNEDITABLE_STEPS}, {"odd": "odd_steps.steps"}
    )

    add_many = _find_step("odd.add_many")

    assert add_many.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)
    assert add_many.is_editable is False


def test_an_integer_default_beyond_a_float_is_listed_as_it_is(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "default-steps",
        {"default_steps.steps": _ODD_DEFAULT_STEPS},
        {"defaults": "default_steps.steps"},
    )

    limit = _find_parameter("defaults.count_up", "limit")

    assert limit.type == StepValueType(kind=StepValueKind.INTEGER)
    assert (limit.has_default, limit.default) == (True, 10**1000)


def test_a_mapping_default_is_kept_and_its_parameter_stays_a_mapping(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "default-steps",
        {"default_steps.steps": _ODD_DEFAULT_STEPS},
        {"defaults": "default_steps.steps"},
    )

    factors = _find_parameter("defaults.scale_all", "factors")

    assert factors.type == StepValueType(kind=StepValueKind.MAPPING)
    assert (factors.has_default, factors.default) == (True, {"gas": 1.0})
    assert _find_step("defaults.scale_all").is_editable is True


_HARD_DEFAULT_STEPS = """\
from tz_ps_workflow import step
from tz_ps_workflow.steps import ComponentId

LOOP = []
LOOP.append(LOOP)

HAS_GAS = ComponentId(component_type="Generator", name="gas")


@step(name="hard.circle", version=1)
def circle(value: float, held: list[str] = LOOP) -> float:
    return value


@step(name="hard.check", version=1)
def check(value: float, has_component: ComponentId = HAS_GAS) -> float:
    return value
"""

_ANNOTATED_STEPS = """\
from typing import Annotated

from tz_ps_workflow import step


@step(name="marked.count", version=1)
def count(value: float, limit: Annotated[int, "units"] | None = None) -> float:
    return value


@step(name="marked.weigh", version=1)
def weigh(value: float, weights: dict[str, complex] | None = None) -> float:
    return value
"""


def _install(install_step_package: Callable[..., None], name: str, source: str) -> None:
    install_step_package(
        f"{name}-steps", {f"{name}_steps.steps": source}, {name: f"{name}_steps.steps"}
    )


def test_a_default_that_holds_itself_leaves_the_registry_readable(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, "hard", _HARD_DEFAULT_STEPS)

    held = _find_parameter("hard.circle", "held")

    assert held.type == StepValueType(kind=StepValueKind.UNKNOWN)
    assert _find_step("hard.check") is not None


def test_a_model_default_is_read_as_its_written_fields(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, "hard", _HARD_DEFAULT_STEPS)

    has_component = _find_parameter("hard.check", "has_component")

    assert has_component.default == {"component_type": "Generator", "name": "gas"}
    assert _find_step("hard.check").is_editable is True


def test_an_optional_marked_type_keeps_its_kind(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    limit = _find_parameter("marked.count", "limit")

    assert limit.type == StepValueType(kind=StepValueKind.INTEGER, is_optional=True)


def test_a_mapping_of_values_no_json_control_can_give_is_unknown(
    install_step_package: Callable[..., None],
) -> None:
    _install(install_step_package, "marked", _ANNOTATED_STEPS)

    weights = _find_parameter("marked.weigh", "weights")

    assert weights.type.kind is StepValueKind.UNKNOWN
    assert _find_step("marked.weigh").is_editable is False


def test_the_registry_reads_no_signature_until_a_caller_asks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    read: list[str] = []
    built = _step_types.build_step_signature

    def count(function: Callable[..., object]) -> _step_types.StepSignature:
        read.append(getattr(function, "__name__", "?"))
        return built(function)

    monkeypatch.setattr("tz_ps_workflow._registry.build_step_signature", count)
    monkeypatch.setattr("tz_ps_workflow._registry._discovered", None)

    # Act
    # A process that only lists the steps, such as a solve child reading the registry,
    # must not pay for every step's signature.
    listed = list_installed_steps()

    # Assert
    assert read == []
    assert listed[0].parameters is not None
    assert read != []
