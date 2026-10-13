"""The refusal of a boolean in a numeric attribute, merged into the model's own refusal.

Pydantic reads ``True`` as ``1.0`` in a float field, so the model alone would store it.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager

from tz_ps_models import AttributeFailure, NetworkModel, ValueShapeError, ValueType
from tz_ps_models.values import is_curve_value

from tz_ps_composer.errors import InvalidComponentAttributesError

_NUMERIC_VALUE_TYPES = (ValueType.INT, ValueType.FLOAT)

_BOOLEAN_REASON = "a boolean is not a number"


def list_boolean_failures(
    model: NetworkModel, component_type: str, attributes: Mapping[str, object]
) -> list[AttributeFailure]:
    """A failure for each numeric attribute that holds a boolean, in the attributes' order.
    A type the framework does not declare has no numeric attribute."""
    numeric = _list_numeric_attributes(model, component_type)
    return [
        AttributeFailure(attribute, reason)
        for attribute, value in attributes.items()
        if attribute in numeric and (reason := _find_boolean_reason(value)) is not None
    ]


def _list_numeric_attributes(model: NetworkModel, component_type: str) -> frozenset[str]:
    declared = model.find_component_type(component_type)
    if declared is None:
        return frozenset()
    return frozenset(
        parameter_type.name
        for parameter_type in declared.parameter_types
        if parameter_type.value_type in _NUMERIC_VALUE_TYPES
    )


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


def sort_failures_by_attribute(
    failures: Sequence[AttributeFailure], attributes: Mapping[str, object]
) -> list[AttributeFailure]:
    """In the order of ``attributes``; a failure for an attribute it does not hold goes
    last."""
    positions = {attribute: position for position, attribute in enumerate(attributes)}
    return sorted(failures, key=lambda failure: positions.get(failure.attribute, len(positions)))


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
