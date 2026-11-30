"""The refusal of a boolean in a numeric attribute, merged into the model's own refusal.

Pydantic reads ``True`` as ``1.0`` in a float field, so the model alone would store it.
"""

from __future__ import annotations

import math
from collections.abc import Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager

from tz_ps_models import AttributeFailure, ComponentType, NetworkModel, ValueShapeError, ValueType
from tz_ps_models.values import is_curve_value

from tz_ps_conductor.errors import InvalidComponentAttributesError

_NUMERIC_VALUE_TYPES = (ValueType.INT, ValueType.FLOAT)

_BOOLEAN_REASON = "a boolean is not a number"


def list_boolean_failures(
    model: NetworkModel, component_type: str, attributes: Mapping[str, object]
) -> list[AttributeFailure]:
    """A failure for each numeric attribute that holds a boolean, in the attributes' order.
    A type the framework does not declare has no numeric attribute."""
    declared = model.find_component_type(component_type)
    if declared is None:
        return []
    return [
        AttributeFailure(attribute, reason)
        for attribute, value in attributes.items()
        if _is_numeric(declared, attribute) and (reason := _find_boolean_reason(value)) is not None
    ]


def _is_numeric(declared: ComponentType, attribute: str) -> bool:
    # A port family member (efficiency2, cost_flow_cap[costs=monetary]) is numeric when its
    # base is, which only the type's family lookup knows.
    parameter_type = declared.find_parameter_type(attribute)
    return parameter_type is not None and parameter_type.value_type in _NUMERIC_VALUE_TYPES


def _find_boolean_reason(value: object) -> str | None:
    if is_curve_value(value):
        return next(
            (
                f"breakpoint {breakpoint}: {_BOOLEAN_REASON}"
                for breakpoint, level in value.items()
                if isinstance(level, bool)
            ),
            None,
        )
    return _BOOLEAN_REASON if isinstance(value, bool) else None


@contextmanager
def validate_numeric_attributes(
    component_type: str,
    name: str,
    refused: Sequence[AttributeFailure],
    error_type: type[InvalidComponentAttributesError | ValueShapeError] = (
        InvalidComponentAttributesError
    ),
) -> Iterator[None]:
    """Wraps the model's build of the same attributes, so one error carries every refusal:
    the model's first, in its order, then ``refused``, in its order. An attribute the model
    refuses keeps the model's entry alone."""
    try:
        yield
    except (InvalidComponentAttributesError, ValueShapeError) as refusal:
        if not refused:
            raise
        named = {failure.attribute.split(".")[0] for failure in refusal.failures}
        failures = [
            *refusal.failures,
            *(failure for failure in refused if failure.attribute not in named),
        ]
        raise build_attributes_error(component_type, name, failures, error_type) from refusal
    if refused:
        raise build_attributes_error(component_type, name, refused, error_type)


def build_attributes_error(
    component_type: str,
    name: str,
    failures: Sequence[AttributeFailure],
    error_type: type[InvalidComponentAttributesError | ValueShapeError] = (
        InvalidComponentAttributesError
    ),
) -> InvalidComponentAttributesError | ValueShapeError:
    return error_type(
        f"invalid attributes for {component_type} {name!r}: "
        + ", ".join(f"{failure.attribute} - {failure.message}" for failure in failures),
        tuple(failures),
    )


def validate_component_numbers(
    model: NetworkModel, component_type: str, name: str, attributes: Mapping[str, object]
) -> AbstractContextManager[None]:
    """Wraps the model's build of the same attributes, so one error carries every refusal:
    the model's first, in its order, then these, in the caller's order. An attribute the
    model refuses keeps the model's entry alone."""
    # The build refuses a boolean too, but a refused build of the values never reaches a
    # curve's breakpoints, so every attribute is checked here.
    booleans = {
        failure.attribute: failure
        for failure in list_boolean_failures(model, component_type, attributes)
    }
    refused = [
        failure
        for attribute, value in attributes.items()
        if (failure := booleans.get(attribute) or _find_non_finite_failure(attribute, value))
    ]
    return validate_numeric_attributes(component_type, name, refused)


def _find_non_finite_failure(attribute: str, value: object) -> AttributeFailure | None:
    """A JSON body can carry a raw ``NaN`` or ``Infinity`` token, which the models read as
    unset or unbounded; a caller sends those as the strings ``"NaN"``, ``"Infinity"`` and
    ``"-Infinity"``. A non-finite value in a curve is left to the model, which refuses it."""
    if isinstance(value, float) and not math.isfinite(value):
        return AttributeFailure(
            attribute, "a number is finite; NaN and the infinities are sent as strings"
        )
    return None
