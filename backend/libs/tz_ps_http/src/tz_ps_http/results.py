"""A solver reports an output either as a per-timestep series or as one constant covering
the whole horizon. A series leaves this module aligned to the run's snapshots, and a
constant as its one number.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass

import numpy as np
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    ComponentType,
    NetworkNoSeries,
    NetworkStatus,
    Parameter,
    RunResult,
    UnknownAttributeError,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_runner.fold import build_run_result

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http.errors import UnreportableObjectiveError
from tz_ps_http.schemas import (
    ComponentOutputs,
    ConstraintResult,
    GlobalConstraintResult,
    OutputsByType,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class OutputSeries:
    url_token: str
    """The plural that addresses the collection, e.g. ``generators`` - this is what keys
    the outputs mapping, not the singular ``component_type`` a component body carries."""

    field_name: str
    component_name: str
    values: float | list[float]


def find_objective(result: RunResult, subject: str) -> float | None:
    """None for a method that reports no objective, such as a power flow."""
    try:
        value = result.attribute(OBJECTIVE)
    except UnknownAttributeError:
        return None
    if not math.isfinite(value):
        raise UnreportableObjectiveError(subject, "no number can hold")
    return value


def build_constraint_results(result: RunResult) -> list[ConstraintResult]:
    return [ConstraintResult.model_validate(held.model_dump()) for held in result.constraints]


def build_global_constraint_results(result: RunResult) -> list[GlobalConstraintResult]:
    return [
        GlobalConstraintResult.model_validate(held.model_dump())
        for held in result.global_constraints
    ]


def build_component_outputs(
    status: NetworkStatus,
    held: Mapping[str, Mapping[str, float | list[float]]],
    single_values: Mapping[str, Mapping[str, float]],
    longer_lengths: Mapping[str, Mapping[str, int]],
) -> ComponentOutputs:
    """Each mapping is keyed attribute, then component name."""
    values: dict[str, dict[str, float]] = {}
    series: dict[str, dict[str, int]] = {}
    for attribute, by_component in held.items():
        for component, value in by_component.items():
            if isinstance(value, list):
                series.setdefault(component, {})[attribute] = len(value)
            else:
                values.setdefault(component, {})[attribute] = value
    for attribute, by_component in single_values.items():
        for component, value in by_component.items():
            values.setdefault(component, {})[attribute] = value
    for attribute, by_component in longer_lengths.items():
        for component, length in by_component.items():
            series.setdefault(component, {})[attribute] = length
    return ComponentOutputs(status=status, values=values, series=series)


def build_outputs(result: RunResult) -> OutputsByType:
    return _build_nested_outputs(_build_output_series(result))


def read_page_outputs(
    holder: Project, name: str, page: NetworkNoSeries, declared: ComponentType
) -> ComponentOutputs:
    """What the solve left for the components of ``page``, which holds components of
    ``declared`` alone: none for a version that is not solved."""
    status = page.record.version.status
    names = [body["name"] for body in page.bodies]
    if status is not NetworkStatus.SUCCEEDED or not names:
        return build_component_outputs(status, {}, {}, {})
    version_id = page.record.version.version_id
    token = declared.url_token
    held = build_outputs(build_run_result(page.results_model)).get(token, {})
    index = holder.get_output_series_index(
        name, version_id=version_id, url_tokens=(token,), component_names=names
    )
    single_values = holder.read_single_value_outputs(index).get(token, {})
    longer_lengths: dict[str, dict[str, int]] = {}
    for series in index.series:
        if series.length > 1:
            identity = series.identity
            longer_lengths.setdefault(identity.attribute, {})[identity.component_name] = (
                series.length
            )
    return build_component_outputs(status, held, single_values, longer_lengths)


def _build_output_series(result: RunResult) -> list[OutputSeries]:
    spellings = ComponentTypeSpellings.find_for_framework(result.framework_name)
    if spellings is None:
        # Do not raise here instead: results are read back long after the solve, and a
        # deployment that no longer registers the framework can still report the run's
        # objective and snapshots.
        return []
    url_tokens = _build_url_tokens_by_type(spellings, result)
    dropped: list[str] = []
    series = [
        series
        for key, parameters in result.result_parameters.items()
        if (url_token := url_tokens.get(key.component_type)) is not None
        for series in _build_series(url_token, key, parameters, dropped)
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
    key: ComponentKey,
    parameters: Sequence[Parameter],
    dropped: list[str],
) -> Iterator[OutputSeries]:
    for parameter in parameters:
        if not np.isfinite(parameter.values).all():
            dropped.append(f"{url_token}.{parameter.attribute} of {key.name!r}")
            continue
        values = _build_reported_values(parameter)
        if values is not None:
            yield OutputSeries(url_token, parameter.attribute, key.name, values)


def _build_reported_values(parameter: Parameter) -> float | list[float] | None:
    """None where there is nothing to report."""
    if parameter.value_kind is ValueKind.CONSTANT:
        return float(parameter.values[0]) if parameter.values.size == 1 else None
    return parameter.values.tolist() or None


def _build_nested_outputs(series: Sequence[OutputSeries]) -> OutputsByType:
    outputs: OutputsByType = {}
    for output in series:
        by_field = outputs.setdefault(output.url_token, {})
        by_field.setdefault(output.field_name, {})[output.component_name] = output.values
    return outputs
