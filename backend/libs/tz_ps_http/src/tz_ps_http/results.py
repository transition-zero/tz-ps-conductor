"""Projection of a solved network onto the results body.

A solver reports an output either as a per-timestep series or as one scalar covering the
whole horizon; both leave this module as a series aligned to the network's timesteps, as
the contract requires.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from tz_ps_models import ComponentModel, ComponentType, NetworkModel

from tz_ps_http.schemas import OutputsByType
from tz_ps_http.vocabulary import Vocabulary

logger = logging.getLogger(__name__)

_NON_FINITE_SENTINELS = frozenset(("Infinity", "-Infinity", "NaN"))
"""The spellings ``ExtendedFloat`` (tz_ps_models) gives a value no float can hold."""


@dataclass(frozen=True)
class SolvedSeries:
    """One output field of one component, one value per snapshot."""

    url_token: str
    """The plural that addresses the collection, e.g. ``generators`` - this is what keys
    the outputs mapping, not the singular ``component_type`` a component body carries."""

    field_name: str
    component_name: str
    values: list[float]


def outputs_of(network: NetworkModel) -> OutputsByType:
    return _nested(_solved_series(network))


def _solved_series(network: NetworkModel) -> list[SolvedSeries]:
    vocabulary = Vocabulary.of_registered(network.framework_name)
    if vocabulary is None:
        # Do not raise here instead: results are read back long after the solve, and a
        # deployment that no longer registers the framework can still report the run's
        # objective and snapshots.
        return []
    snapshot_count = len(network.timesteps)
    return [
        series
        for component_type in vocabulary.declared_types
        for component in network.of_type(component_type)
        for series in _series_of(component, component_type, snapshot_count)
    ]


def _series_of(
    component: ComponentModel, component_type: ComponentType, snapshot_count: int
) -> Iterator[SolvedSeries]:
    for field_name in _output_fields_of(component, component_type):
        value = component.effective_value(field_name)
        values = _aligned(value, snapshot_count)
        if values is None:
            _log_non_finite(value, f"{component_type.list_name}.{field_name}", component.name)
            continue
        yield SolvedSeries(component_type.list_name, field_name, component.name, values)


def _log_non_finite(value: object, field: str, component_name: str) -> None:
    """An unset field and a string-valued output are both absent by design; only a number
    that is not finite is a solved result the body cannot carry."""
    if _is_non_finite(value):
        logger.info("dropped non-finite output %s of component %r", field, component_name)


def _is_non_finite(value: object) -> bool:
    values = value if isinstance(value, tuple) else (value,)
    return any(_is_non_finite_scalar(each) for each in values)


def _is_non_finite_scalar(value: object) -> bool:
    if isinstance(value, str):
        return value in _NON_FINITE_SENTINELS
    return isinstance(value, float) and not math.isfinite(value)


def _output_fields_of(component: ComponentModel, component_type: ComponentType) -> list[str]:
    """The type's declared outputs, plus the ones only this component can name: a
    three-port link reports a `p2` no list of parameter types reaches."""
    declared = [each.name for each in component_type.parameter_types if each.is_output_field]
    return [*declared, *component_type.expanded_output_fields(component)]


def _aligned(value: object, snapshot_count: int) -> list[float] | None:
    """None where the field is unset or any value is non-finite, which is left out
    rather than widening the contract's numeric series."""
    values = value if isinstance(value, tuple) else (value,) * snapshot_count
    numbers = []
    for each in values:
        number = _number_of(each)
        if number is None:
            return None
        numbers.append(number)
    return numbers


def _number_of(value: object) -> float | None:
    """A non-finite value reaches here as a float or as its sentinel string, and both
    read as None: JSONResponse refuses inf and nan."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _nested(series: Sequence[SolvedSeries]) -> OutputsByType:
    outputs: OutputsByType = {}
    for each in series:
        by_field = outputs.setdefault(each.url_token, {})
        by_field.setdefault(each.field_name, {})[each.component_name] = each.values
    return outputs
