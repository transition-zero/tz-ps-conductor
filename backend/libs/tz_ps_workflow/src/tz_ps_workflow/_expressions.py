from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, get_args, get_origin

from tz_ps_expressions import (
    Expression,
    Shape,
    build_derived_shape,
    list_derived_form_problems,
    parse_derived_value,
)
from tz_ps_models import (
    ConstraintCheckError,
    ConstraintSyntaxError,
    DivisionByZeroError,
    Framework,
    NetworkModel,
    ProblemSeverity,
)
from tz_ps_models.expressions import Cells, ExpressionProblem, ValueLookup

from tz_ps_conductor import Network
from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._graph import StepCall
from tz_ps_workflow._references import Reference
from tz_ps_workflow.errors import (
    ExpressionGapError,
    InvalidExpressionError,
    NotOneNumberError,
    UnsupportedValueError,
    set_refusal_place,
)


@dataclass(frozen=True)
class OneNumberOver:
    """Marks a step parameter, ``Annotated[str, OneNumberOver("net")]``, whose expression must
    give one number over the network in the parameter that ``network`` names. ``add_step``
    checks it against the framework of that network."""

    network: str


def validate_call_expressions(call: StepCall, frameworks: Mapping[str, str]) -> None:
    """``frameworks`` holds the framework of each network argument, by its parameter's name."""
    for argument in iterate_bound_arguments(call):
        marker = _find_marker(argument.annotation)
        if marker is not None:
            with set_refusal_place(call.step_id, argument.name):
                place = call.build_argument_place(argument.name)
                _validate_written_expression(argument.value, frameworks.get(marker.network), place)


def calculate_one_number(net: Network, text: str) -> float:
    """``Network.calculate_derived_value`` checks each name against the network itself, so this
    adds only the checks with no network that ``add_step`` makes, and the shape."""
    subject = f"the expression {text!r}"
    expression = _parse(text, subject)
    _validate_parsed_expression(expression, net.framework_name, subject)
    cells = _calculate_cells(net, text, subject)
    return _get_one_number(cells, net, subject)


def _find_marker(annotation: object) -> OneNumberOver | None:
    if get_origin(annotation) is not Annotated:
        return None
    markers = (
        metadata for metadata in get_args(annotation)[1:] if isinstance(metadata, OneNumberOver)
    )
    return next(markers, None)


def _validate_written_expression(value: object, framework: str | None, place: str) -> None:
    if isinstance(value, Reference):
        raise UnsupportedValueError(
            f"{place} reads {value!r}; write the expression into the call as text, so that "
            "add_step can check it"
        )
    assert isinstance(value, str), "the argument's type check takes a str alone"
    _validate_expression_text(value, framework, f"{place} holds {value!r}, which")


def _validate_expression_text(text: str, framework: str | None, subject: str) -> None:
    _validate_parsed_expression(_parse(text, subject), framework, subject)


def _validate_parsed_expression(
    expression: Expression, framework: str | None, subject: str
) -> None:
    """The lookup has no network, so this check aligns no names and lets pass what only a
    network decides."""
    check = _find_framework_check(framework, None)
    if check is not None:
        _validate_names(expression, check, subject)
        shape = build_derived_shape(expression, check.lookup, check.framework)
        _validate_one_number(shape, check.framework.name, subject)


def _parse(text: str, subject: str) -> Expression:
    try:
        return parse_derived_value(text)
    except ConstraintSyntaxError as refusal:
        raise _build_syntax_refusal(refusal, subject) from refusal


def _validate_names(expression: Expression, check: _FrameworkCheck, subject: str) -> None:
    """The framework refuses each name and filter key it does not hold. What the lookup
    decides depends on whether it was built with the network."""
    problems = list_derived_form_problems(expression, check.lookup, check.framework)
    errors = [problem for problem in problems if problem.severity is ProblemSeverity.ERROR]
    if errors:
        raise _build_check_refusal(errors[0], check.framework.name, subject)


def _calculate_cells(net: Network, text: str, subject: str) -> Cells:
    try:
        return net.calculate_derived_value(text)
    except ConstraintCheckError as refusal:
        raise _build_check_refusal(
            refusal, _read_framework_name(net.framework_name), subject
        ) from refusal
    except DivisionByZeroError as refusal:
        raise ExpressionGapError(
            f"{subject} gives no value on the network {net.name!r}: it divides by zero at "
            f"position {refusal.position}"
        ) from refusal


def _build_syntax_refusal(refusal: ConstraintSyntaxError, subject: str) -> InvalidExpressionError:
    return InvalidExpressionError(
        f"{subject} has a syntax error at position {refusal.position}: {refusal.message}"
    )


def _build_check_refusal(
    refusal: ConstraintCheckError | ExpressionProblem, framework: str, subject: str
) -> InvalidExpressionError:
    return InvalidExpressionError(
        f"{subject} is refused on {framework} at position {refusal.position}: {refusal.message}"
    )


def _validate_one_number(shape: Shape, framework: str, subject: str) -> None:
    dimension_flags = (
        ("each component", shape.has_components),
        ("each timestep", shape.has_time),
    )
    dimensions = [dimension for dimension, is_held in dimension_flags if is_held]
    if dimensions:
        raise NotOneNumberError(
            f"{subject} gives one value for {' and '.join(dimensions)} on {framework}, not one "
            "number"
        )


def _get_one_number(cells: Cells, net: Network, subject: str) -> float:
    if not cells.is_held[0, 0]:
        raise ExpressionGapError(f"{subject} gives no value on the network {net.name!r}")
    value = float(cells.values[0, 0])
    if not math.isfinite(value):
        raise ExpressionGapError(
            f"{subject} gives {value} on the network {net.name!r}, not a finite number"
        )
    return value


@dataclass(frozen=True)
class _FrameworkCheck:
    """The framework's ``name`` is as it registers itself, which every message carries
    (#1900)."""

    lookup: ValueLookup
    framework: Framework


def _find_framework_check(
    framework: str | None, net: NetworkModel | None
) -> _FrameworkCheck | None:
    """None for a framework this process does not register, or one that offers no lookup: the
    check then reads the syntax alone."""
    if framework is None or not Framework.is_registered(framework):
        return None
    registered = Framework.get(framework)
    lookup = registered.find_value_lookup(net)
    return None if lookup is None else _FrameworkCheck(lookup, registered)


def _read_framework_name(framework: str) -> str:
    """The name the framework registers itself under, which every message of the check carries
    (#1900), and the network's own spelling for one this process does not register."""
    return Framework.get(framework).name if Framework.is_registered(framework) else framework
