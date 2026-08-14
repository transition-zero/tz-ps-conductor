"""Projection of a solved network onto the results body.

A solver reports an output either as a per-timestep series or as one scalar covering the
whole horizon; both leave this module as a series aligned to the network's timesteps, as
the contract requires.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from tz_ps_models import ComponentModel, ComponentType, NetworkModel

from tz_ps_http.schemas import OutputsByType
from tz_ps_http.vocabulary import Vocabulary


@dataclass(frozen=True)
class SolvedSeries:
    """One output field of one component, one value per snapshot."""

    component_type: str
    """The public plural name, e.g. ``generators``."""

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
    for field_name in _output_fields_of(component_type):
        values = _aligned(component.effective_value(field_name), snapshot_count)
        if values is not None:
            yield SolvedSeries(
                component_type=component_type.list_name,
                field_name=field_name,
                component_name=component.name,
                values=values,
            )


def _output_fields_of(component_type: ComponentType) -> list[str]:
    """Only the fields that can carry a time series: the contract shapes outputs as
    series, and a scalar-only result has no snapshot axis to repeat along."""
    return [
        each.name
        for each in component_type.parameter_types
        if each.is_output_field and each.supports_series
    ]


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
    """None for a non-finite value, which arrives as its sentinel string."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _nested(series: Sequence[SolvedSeries]) -> OutputsByType:
    outputs: OutputsByType = {}
    for each in series:
        by_field = outputs.setdefault(each.component_type, {})
        by_field.setdefault(each.field_name, {})[each.component_name] = each.values
    return outputs
