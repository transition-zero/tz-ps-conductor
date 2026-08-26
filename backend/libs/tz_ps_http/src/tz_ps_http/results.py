"""Projection of a run's result parameters onto the results body.

A solver reports an output either as a per-timestep series or as one constant covering
the whole horizon; both leave this module as a series aligned to the run's snapshots, as
the contract requires.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    ComponentType,
    Parameter,
    RunResult,
    UnknownAttributeError,
)
from tz_ps_models.parameter import ValueKind

from tz_ps_http.errors import UnreportableObjectiveError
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


def objective_of(result: RunResult, run_id: str) -> float:
    """Raises UnreportableObjectiveError rather than letting a value the contract types
    as a number reach the encoder, which refuses inf and nan."""
    try:
        value = result.attribute(OBJECTIVE)
    except UnknownAttributeError:
        raise UnreportableObjectiveError(run_id, "the run never produced") from None
    if _is_non_finite(value):
        raise UnreportableObjectiveError(run_id, "no number can hold")
    return float(value)


def outputs_of(result: RunResult) -> OutputsByType:
    return _nested(_solved_series(result))


def _solved_series(result: RunResult) -> list[SolvedSeries]:
    vocabulary = Vocabulary.of_registered(result.framework_name)
    if vocabulary is None:
        # Do not raise here instead: results are read back long after the solve, and a
        # deployment that no longer registers the framework can still report the run's
        # objective and snapshots.
        return []
    projections = _projections_by_type(vocabulary, result)
    return [
        series
        for key, parameters in result.result_parameters.items()
        if (projection := projections.get(key.component_type)) is not None
        for series in _series_of(projection, key, parameters)
    ]


@dataclass(frozen=True)
class _Projection:
    """How one component type's parameters reach the wire."""

    url_token: str
    field_names: frozenset[str]
    snapshot_count: int


def _projections_by_type(vocabulary: Vocabulary, result: RunResult) -> dict[str, _Projection]:
    """Resolved per component type, not per component: what a Generator reports is what
    every other generator reports."""
    snapshot_count = len(result.timesteps)
    return {
        type_name: _projection_of(declared, snapshot_count)
        for type_name in {key.component_type for key in result.result_parameters}
        if (declared := vocabulary.declared_type_named(type_name)) is not None
    }


def _projection_of(component_type: ComponentType, snapshot_count: int) -> _Projection:
    return _Projection(
        url_token=component_type.list_name,
        field_names=_reportable_fields(component_type),
        snapshot_count=snapshot_count,
    )


def _series_of(
    projection: _Projection, key: ComponentKey, parameters: Sequence[Parameter]
) -> Iterator[SolvedSeries]:
    for parameter in parameters:
        if parameter.attribute not in projection.field_names or parameter.has_coordinates:
            continue
        values = _aligned(parameter, projection.snapshot_count)
        if values:
            yield SolvedSeries(
                url_token=projection.url_token,
                field_name=parameter.attribute,
                component_name=key.name,
                values=values,
            )


def _reportable_fields(component_type: ComponentType) -> frozenset[str]:
    """Only the fields that can carry a time series: the contract shapes outputs as
    series, and a scalar-only result has no snapshot axis to repeat along."""
    return frozenset(
        each.name
        for each in component_type.parameter_types
        if each.is_output_field and each.supports_series
    )


def _is_non_finite(value: object) -> bool:
    if isinstance(value, str):
        return value in _NON_FINITE_SENTINELS
    return isinstance(value, float) and not math.isfinite(value)


def _aligned(parameter: Parameter, snapshot_count: int) -> list[float]:
    """Empty where there is nothing to report: the parameter holds no values, or one of
    them is non-finite, which is left out rather than widening the contract's numeric
    series."""
    values = (
        parameter.values * snapshot_count
        if parameter.value_kind is ValueKind.CONSTANT
        else parameter.values
    )
    numbers = []
    for each in values:
        number = _number_of(each)
        if number is None:
            return []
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
