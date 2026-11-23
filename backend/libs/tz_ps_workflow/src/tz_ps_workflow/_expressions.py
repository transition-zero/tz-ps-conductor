from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, get_args, get_origin

from tz_ps_expressions import (
    ConstraintCheckError,
    ConstraintSyntaxError,
    DivisionByZeroError,
    Expression,
    Shape,
    build_derived_shape,
    list_derived_form_problems,
    parse_derived_value,
)
from tz_ps_models import Framework, NetworkModel, ProblemSeverity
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
            place = call.build_argument_place(argument.name)
            _validate_written_expression(argument.value, frameworks.get(marker.network), place)


def calculate_one_number(net: Network, text: str) -> float:
    subject = f"the expression {text!r}"
    expression = _parse(text, subject)
    _validate_parsed_expression(expression, net.framework_name, subject)
    _validate_names_on_network(expression, net, subject)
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
    lookup = _find_framework_lookup(framework, None)
    if framework is not None and lookup is not None:
        _validate_names(expression, lookup, framework, subject)
        shape = build_derived_shape(expression, lookup, framework)
        _validate_one_number(shape, framework, subject)


def _validate_names_on_network(expression: Expression, net: Network, subject: str) -> None:
    """Only the network decides some names, such as a Calliope input held for each label, so
    the check with no network takes them."""
    lookup = _find_framework_lookup(net.framework_name, net.model)
    if lookup is not None:
        _validate_names(expression, lookup, net.framework_name, subject)


def _parse(text: str, subject: str) -> Expression:
    try:
        return parse_derived_value(text)
    except ConstraintSyntaxError as refusal:
        raise _build_syntax_refusal(refusal, subject) from refusal


def _validate_names(
    expression: Expression, lookup: ValueLookup, framework: str, subject: str
) -> None:
    """The framework refuses each name and filter key it does not hold. What the lookup
    decides depends on whether it was built with the network."""
    problems = list_derived_form_problems(expression, lookup, framework)
    errors = [problem for problem in problems if problem.severity is ProblemSeverity.ERROR]
    if errors:
        raise _build_check_refusal(errors[0], framework, subject)


def _calculate_cells(net: Network, text: str, subject: str) -> Cells:
    try:
        return net.calculate_derived_value(text)
    except ConstraintCheckError as refusal:
        raise _build_check_refusal(refusal, net.framework_name, subject) from refusal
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


def _find_framework_lookup(framework: str | None, net: NetworkModel | None) -> ValueLookup | None:
    """None for a framework this process does not register, or one that offers no lookup: the
    check then reads the syntax alone."""
    if framework is None or not Framework.is_registered(framework):
        return None
    return Framework.get(framework).find_value_lookup(net)
