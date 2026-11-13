from __future__ import annotations

from collections.abc import Callable

from tz_ps_workflow import StepDescription, StepField, StepParameter, StepValueKind, StepValueType
from tz_ps_workflow import list_steps as list_installed_steps

_UNEDITABLE_STEPS = """\
from tz_ps_workflow import step


@step(name="odd.shift", version=1)
def shift(value: complex) -> float:
    return abs(value)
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


def test_every_built_in_step_can_be_edited() -> None:
    built_in = [step for step in list_installed_steps() if step.name.startswith("workflow.")]

    assert [step.name for step in built_in if not step.is_editable] == []


def test_a_step_with_a_parameter_outside_the_vocabulary_cannot_be_edited(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "odd-steps", {"odd_steps.steps": _UNEDITABLE_STEPS}, {"odd": "odd_steps.steps"}
    )

    shift = _find_step("odd.shift")

    assert shift.is_editable is False
    assert shift.parameters[0].type == StepValueType(kind=StepValueKind.UNKNOWN)
