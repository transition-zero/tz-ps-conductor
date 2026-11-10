from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, Final, get_args, get_origin

from tz_ps_expressions import (
    ConstraintCheckError,
    ConstraintSyntaxError,
    DivisionByZeroError,
    Expression,
    Shape,
    build_derived_shape,
    parse_derived_value,
)
from tz_ps_models import Framework, NetworkModel
from tz_ps_models.expressions import (
    AttributeFacts,
    Cells,
    ExpressionLookup,
    Quantity,
    Selection,
)

from tz_ps_composer import Network
from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._graph import StepCall
from tz_ps_workflow._references import Reference
from tz_ps_workflow.errors import (
    ExpressionGapError,
    InvalidExpressionError,
    NotOneNumberError,
    UnsupportedValueError,
)

_CHECKED_NETWORK_NAME: Final = "expression-check"


@dataclass(frozen=True)
class OneNumberOver:
    """Marks a step parameter, ``Annotated[str, OneNumberOver("net")]``, whose expression must
    give one number over the network in the parameter ``network``. ``add_step`` checks it
    against the framework of that network."""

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
    cells = _calculate_cells(net, text, subject)
    _validate_one_number(_build_cells_shape(cells), net.framework_name, subject)
    if not cells.is_held[0, 0]:
        raise ExpressionGapError(f"{subject} gives no value on the network {net.name!r}")
    return float(cells.values[0, 0])


def _find_marker(annotation: object) -> OneNumberOver | None:
    if get_origin(annotation) is not Annotated:
        return None
    markers = (held for held in get_args(annotation)[1:] if isinstance(held, OneNumberOver))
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
    expression = _parse(text, subject)
    lookup = _find_framework_lookup(framework)
    if framework is not None and lookup is not None:
        shape = _build_shape(expression, lookup, framework, subject)
        _validate_one_number(shape, framework, subject)


def _parse(text: str, subject: str) -> Expression:
    try:
        return parse_derived_value(text)
    except ConstraintSyntaxError as refusal:
        raise _build_syntax_refusal(refusal, subject) from refusal


def _build_shape(
    expression: Expression, lookup: ExpressionLookup, framework: str, subject: str
) -> Shape:
    try:
        return build_derived_shape(expression, lookup, framework)
    except ConstraintCheckError as refusal:
        raise _build_check_refusal(refusal, framework, subject) from refusal


def _calculate_cells(net: Network, text: str, subject: str) -> Cells:
    try:
        return net.calculate_derived_value(text)
    except ConstraintSyntaxError as refusal:
        raise _build_syntax_refusal(refusal, subject) from refusal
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
    refusal: ConstraintCheckError, framework: str, subject: str
) -> InvalidExpressionError:
    return InvalidExpressionError(
        f"{subject} is refused on {framework} at position {refusal.position}: {refusal.message}"
    )


def _validate_one_number(shape: Shape, framework: str, subject: str) -> None:
    held = (("each component", shape.has_components), ("each timestep", shape.has_time))
    dimensions = [dimension for dimension, is_held in held if is_held]
    if dimensions:
        raise NotOneNumberError(
            f"{subject} gives one value for {' and '.join(dimensions)} on {framework}, not one "
            "number"
        )


def _build_cells_shape(cells: Cells) -> Shape:
    return Shape(has_components=cells.components is not None, has_time=cells.has_time)


def _find_framework_lookup(framework: str | None) -> ExpressionLookup | None:
    """None where the check can read no names: a network of no declared framework, a
    framework that no package in this process registers, or one that calculates no derived
    value."""
    if framework is None or not Framework.is_registered(framework):
        return None
    network = NetworkModel(name=_CHECKED_NETWORK_NAME, framework_name=framework)
    lookup = Framework.get(framework).find_value_lookup(network)
    return None if lookup is None else _FrameworkLookup(lookup)


@dataclass(frozen=True)
class _FrameworkLookup:
    """A framework's attributes with no network at hand, so the check aligns no names."""

    lookup: ExpressionLookup

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return self.lookup.find_attribute(component_type, attribute)

    def has_network(self) -> bool:
        return False

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return []
