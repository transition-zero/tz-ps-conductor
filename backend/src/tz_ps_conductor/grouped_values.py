"""What a grouped read's value and keys are, checked against the framework's registry."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_expressions import find_measure
from tz_ps_models import (
    COMPONENT_KEY,
    TIME_KEY,
    ComponentType,
    QueriedValueKind,
    SeriesSupport,
    ValueQuery,
    ValueType,
)

from tz_ps_conductor.errors import (
    QueriedValueNotNumericError,
    QueryTimeNotAvailableError,
    UnknownGroupKeyError,
    UnknownQueriedValueError,
)

_NUMERIC = (ValueType.INT, ValueType.FLOAT)

_GROUPABLE = (ValueType.STRING, ValueType.BOOL)


@dataclass(frozen=True)
class QueriedValueFacts:
    unit: str | None
    varies_over_time: bool
    is_result: bool
    default: float | None
    """The number a component that states none holds, or None where the registry gives no
    number (decision 47)."""


def build_queried_value_facts(
    component_type: ComponentType, query: ValueQuery, framework_name: str
) -> QueriedValueFacts:
    """Raises UnknownQueriedValueError, QueriedValueNotNumericError, UnknownGroupKeyError
    and QueryTimeNotAvailableError."""
    facts = _build_facts(component_type, query, framework_name)
    for key in dict.fromkeys([*query.group_by, *query.filters]):
        _validate_key(component_type, key, facts)
    return facts


def _build_facts(
    component_type: ComponentType, query: ValueQuery, framework_name: str
) -> QueriedValueFacts:
    name = query.value.name
    if query.value.kind is QueriedValueKind.MEASURE:
        measure = find_measure(name)
        if (
            measure is None
            or framework_name.strip().lower() not in measure.frameworks
            or (
                measure.component_types is not None
                and component_type.name not in measure.component_types
            )
        ):
            raise UnknownQueriedValueError(f"{component_type.name} has no measure {name!r}")
        return QueriedValueFacts(measure.get_unit(framework_name), measure.is_over_time, True, None)
    parameter = component_type.find_parameter_type(name)
    if parameter is None:
        raise UnknownQueriedValueError(f"{component_type.name} has no attribute {name!r}")
    if parameter.value_type not in _NUMERIC:
        raise QueriedValueNotNumericError(
            f"{component_type.name}'s {name!r} holds {parameter.value_type.value}, not a number"
        )
    default = parameter.default
    return QueriedValueFacts(
        parameter.unit,
        parameter.series_support is not SeriesSupport.NONE,
        parameter.is_output_field,
        float(default)
        if isinstance(default, (int, float)) and not isinstance(default, bool)
        else None,
    )


def _validate_key(component_type: ComponentType, key: str, facts: QueriedValueFacts) -> None:
    if key == TIME_KEY:
        if not facts.varies_over_time:
            raise QueryTimeNotAvailableError("the value does not vary over time")
        return
    if key == COMPONENT_KEY:
        return
    parameter = component_type.find_parameter_type(key)
    if parameter is None or parameter.value_type not in _GROUPABLE:
        raise UnknownGroupKeyError(
            f"{component_type.name} holds no text or yes/no field {key!r} to group by"
        )
