"""What a grouped read's value and keys are, checked against the framework's registry."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field, replace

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
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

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
    key_defaults: Mapping[str, str] = field(default_factory=dict)
    measure_unit: str | None = None


def build_queried_value_facts(
    component_type: ComponentType, query: ValueQuery, framework_name: str
) -> QueriedValueFacts:
    """Raises UnknownQueriedValueError, QueriedValueNotNumericError, UnknownGroupKeyError
    and QueryTimeNotAvailableError."""
    facts = _build_facts(component_type, query, framework_name)
    key_defaults = {
        key: default
        for key in dict.fromkeys([*query.group_by, *query.filters])
        if (default := _find_key_default(component_type, key, facts)) is not None
    }
    return replace(facts, key_defaults=key_defaults)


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
        return QueriedValueFacts(
            measure.get_unit(framework_name),
            measure.is_over_time,
            True,
            None,
            measure_unit=measure.unit,
        )
    parameter = component_type.find_parameter_type(name)
    if parameter is None:
        raise UnknownQueriedValueError(f"{component_type.name} has no attribute {name!r}")
    if parameter.value_type not in _NUMERIC:
        raise QueriedValueNotNumericError(
            f"{component_type.name}'s {name!r} holds {parameter.value_type.value}, not a number"
        )
    if parameter.curve is not None:
        raise QueriedValueNotNumericError(
            f"{component_type.name}'s {name!r} can hold a curve, not only a number"
        )
    return QueriedValueFacts(
        parameter.unit,
        parameter.series_support is not SeriesSupport.NONE,
        parameter.is_output_field,
        _find_number(parameter.default),
    )


def _find_number(default: object) -> float | None:
    """PyPSA's ``NaN`` default means unset, so it holds no value; an infinite default is a
    number."""
    if isinstance(default, str):
        number = NON_FINITE_BY_SPELLING.get(default)
        return None if number is None or math.isnan(number) else number
    if isinstance(default, bool) or not isinstance(default, (int, float)):
        return None
    return float(default)


def _find_key_default(
    component_type: ComponentType, key: str, facts: QueriedValueFacts
) -> str | None:
    """The text a component that states no ``key`` groups under, as its default reads.
    Raises UnknownGroupKeyError or QueryTimeNotAvailableError for a key the value cannot
    be grouped by."""
    if key == TIME_KEY:
        if not facts.varies_over_time:
            raise QueryTimeNotAvailableError("the value does not vary over time")
        return None
    if key == COMPONENT_KEY:
        return None
    parameter = component_type.find_parameter_type(key)
    if parameter is None or parameter.value_type not in _GROUPABLE:
        raise UnknownGroupKeyError(
            f"{component_type.name} holds no text or yes/no field {key!r} to group by"
        )
    default = parameter.default
    if isinstance(default, bool):
        return "true" if default else "false"
    return default if isinstance(default, str) else None
