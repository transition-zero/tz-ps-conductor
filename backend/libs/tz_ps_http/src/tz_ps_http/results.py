"""A solver reports an output either as a per-timestep series or as one constant covering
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
    Parameter,
    RunResult,
    UnknownAttributeError,
)
from tz_ps_models.parameter import ValueKind

from tz_ps_composer.component_type_spellings import ComponentTypeSpellings
from tz_ps_http.errors import UnreportableObjectiveError
from tz_ps_http.schemas import ConstraintResult, OutputsByType

logger = logging.getLogger(__name__)

_NON_FINITE_SENTINELS = frozenset(("Infinity", "-Infinity", "NaN"))
"""The spellings ``ExtendedFloat`` (tz_ps_models) gives a value no float can hold."""


@dataclass(frozen=True)
class OutputSeries:
    url_token: str
    """The plural that addresses the collection, e.g. ``generators`` - this is what keys
    the outputs mapping, not the singular ``component_type`` a component body carries."""

    field_name: str
    component_name: str
    values: list[float]


def get_objective(result: RunResult, subject: str) -> float:
    try:
        value = result.attribute(OBJECTIVE)
    except UnknownAttributeError:
        raise UnreportableObjectiveError(subject, "the run never produced") from None
    if _is_non_finite(value):
        raise UnreportableObjectiveError(subject, "no number can hold")
    return float(value)


def build_constraint_results(result: RunResult) -> list[ConstraintResult]:
    return [ConstraintResult.model_validate(held.model_dump()) for held in result.constraints]


def build_outputs(result: RunResult) -> OutputsByType:
    return _build_nested_outputs(_build_output_series(result))


def _build_output_series(result: RunResult) -> list[OutputSeries]:
    spellings = ComponentTypeSpellings.find_for_framework(result.framework_name)
    if spellings is None:
        # Do not raise here instead: results are read back long after the solve, and a
        # deployment that no longer registers the framework can still report the run's
        # objective and snapshots.
        return []
    url_tokens = _build_url_tokens_by_type(spellings, result)
    snapshot_count = len(result.timesteps)
    dropped: list[str] = []
    series = [
        series
        for key, parameters in result.result_parameters.items()
        if (url_token := url_tokens.get(key.component_type)) is not None
        for series in _build_series(url_token, snapshot_count, key, parameters, dropped)
    ]
    if dropped:
        logger.info("dropped %d non-finite outputs, first %s", len(dropped), dropped[0])
    return series


def _build_url_tokens_by_type(
    spellings: ComponentTypeSpellings, result: RunResult
) -> dict[str, str]:
    """Resolved per component type, not per component: what a Generator reports is what
    every other generator reports."""
    return {
        type_name: declared.url_token
        for type_name in {key.component_type for key in result.result_parameters}
        if (declared := spellings.find_declared_type(type_name)) is not None
    }


def _build_series(
    url_token: str,
    snapshot_count: int,
    key: ComponentKey,
    parameters: Sequence[Parameter],
    dropped: list[str],
) -> Iterator[OutputSeries]:
    for parameter in parameters:
        values = _build_aligned_values(parameter, snapshot_count)
        if not values:
            if _holds_non_finite(parameter):
                dropped.append(f"{url_token}.{parameter.attribute} of {key.name!r}")
            continue
        yield OutputSeries(url_token, parameter.attribute, key.name, values)


def _holds_non_finite(parameter: Parameter) -> bool:
    """A string-valued output is absent by design; only a number that is not finite is a
    solved result the body cannot carry."""
    return any(_is_non_finite(value) for value in parameter.values)


def _is_non_finite(value: object) -> bool:
    if isinstance(value, str):
        return value in _NON_FINITE_SENTINELS
    return isinstance(value, float) and not math.isfinite(value)


def _build_aligned_values(parameter: Parameter, snapshot_count: int) -> list[float]:
    """Empty where there is nothing to report."""
    values = (
        parameter.values * snapshot_count
        if parameter.value_kind is ValueKind.CONSTANT
        else parameter.values
    )
    numbers = []
    for value in values:
        number = _as_number(value)
        if number is None:
            return []
        numbers.append(number)
    return numbers


def _as_number(value: object) -> float | None:
    """A non-finite value reaches here as a float or as its sentinel string, and both
    read as None: JSONResponse refuses inf and nan."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _build_nested_outputs(series: Sequence[OutputSeries]) -> OutputsByType:
    outputs: OutputsByType = {}
    for output in series:
        by_field = outputs.setdefault(output.url_token, {})
        by_field.setdefault(output.field_name, {})[output.component_name] = output.values
    return outputs
