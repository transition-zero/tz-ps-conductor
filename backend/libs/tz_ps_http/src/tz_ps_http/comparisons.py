"""Runs side by side, as ``POST /runs:compare`` answers them."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from tz_ps_models import Dimension, ProblemSeverity
from tz_ps_models.values import find_unmatched_timestep

from tz_ps_http.schemas import (
    ComparedDerivedValue,
    ComparedMeasure,
    ComparedMeasureCell,
    ComparedMeasureRow,
    ComparedRun,
    ConstraintCheckProblem,
    DerivedValueResult,
    DerivedValueResults,
    MeasureQuery,
    MeasureValues,
    Run,
    RunComparison,
    RunMeasures,
)

_Group = tuple[str | None, ...]

_DIFFERENT_TIME_AXES = ConstraintCheckProblem(
    severity=ProblemSeverity.WARNING,
    message="Not comparable: the runs are on different time axes.",
    position=None,
    end=None,
)


@dataclass(frozen=True)
class RunReading:
    run: Run
    framework: str
    measures: RunMeasures
    derived_values: DerivedValueResults


def build_run_comparison(query: MeasureQuery, readings: Sequence[RunReading]) -> RunComparison:
    timesteps = _find_shared_timesteps(readings)
    is_shared = timesteps is not None
    group_by = query.group_by
    return RunComparison(
        runs=[_build_compared_run(reading) for reading in readings],
        timesteps=timesteps,
        group_by=list(group_by),
        measures=[
            _build_compared_measure(name, group_by, readings, is_shared)
            for name in _list_measure_names(query.measures, readings)
        ],
        derived_values=[
            _build_compared_derived_value(name, readings, is_shared)
            for name in _list_derived_value_names(readings)
        ],
    )


def _find_shared_timesteps(readings: Sequence[RunReading]) -> list[str] | None:
    if not readings:
        return None
    first, *others = (reading.measures.timesteps for reading in readings)
    for axis in others:
        if len(axis) != len(first) or find_unmatched_timestep(axis, first) is not None:
            return None
    return list(first)


def _build_compared_run(reading: RunReading) -> ComparedRun:
    return ComparedRun(
        run=reading.run,
        framework=reading.framework,
        version_id=reading.derived_values.version_id,
        measures_computing=reading.measures.measures_computing,
        measures_unavailable=reading.measures.measures_unavailable,
    )


def _list_measure_names(named: Sequence[str], readings: Sequence[RunReading]) -> list[str]:
    if named:
        return list(named)
    held = (measure.name for reading in readings for measure in reading.measures.measures)
    return list(dict.fromkeys(held))


def _find_measure_values(reading: RunReading, name: str) -> MeasureValues | None:
    return next((measure for measure in reading.measures.measures if measure.name == name), None)


def _build_compared_measure(
    name: str, group_by: Sequence[str], readings: Sequence[RunReading], is_shared: bool
) -> ComparedMeasure:
    """Its dimensions are those of the first run whose framework declares it, and where
    another run's framework declares other dimensions, its cells hold totals alone."""
    by_run = [_find_measure_values(reading, name) for reading in readings]
    first = next(values for values in by_run if values is not None)
    keeps_values = is_shared and all(
        values is None or values.dimensions == first.dimensions for values in by_run
    )
    cells_by_group: dict[_Group, list[ComparedMeasureCell | None]] = {}
    for position, values in enumerate(by_run):
        for row in values.rows if values is not None else ():
            group = tuple(row.group.get(key) for key in group_by)
            cells = cells_by_group.setdefault(group, [None] * len(readings))
            cells[position] = ComparedMeasureCell(
                total=row.total, values=row.values if keeps_values else None
            )
    return ComparedMeasure(
        name=name,
        units=[first.unit if values is None else values.unit for values in by_run],
        dimensions=list(first.dimensions),
        absent_from=[
            reading.run.id
            for reading, values in zip(readings, by_run, strict=True)
            if values is None
        ],
        rows=[
            ComparedMeasureRow(group=dict(zip(group_by, group, strict=True)), cells=cells)
            for group, cells in sorted(
                cells_by_group.items(), key=lambda held: _build_sort_key(held[0])
            )
        ],
    )


def _build_sort_key(group: _Group) -> tuple[tuple[bool, str], ...]:
    return tuple((value is not None, value or "") for value in group)


def _list_derived_value_names(readings: Sequence[RunReading]) -> list[str]:
    first_spelling: dict[str, str] = {}
    for reading in readings:
        for result in reading.derived_values.derived_values:
            first_spelling.setdefault(_normalise_derived_value_name(result.name), result.name)
    return list(first_spelling.values())


def _normalise_derived_value_name(name: str) -> str:
    return name.lower()


def _build_compared_derived_value(
    name: str, readings: Sequence[RunReading], is_shared: bool
) -> ComparedDerivedValue:
    results: list[DerivedValueResult | None] = []
    for reading in readings:
        held = next(
            (
                result
                for result in reading.derived_values.derived_values
                if _normalise_derived_value_name(result.name) == _normalise_derived_value_name(name)
            ),
            None,
        )
        results.append(held if held is None or is_shared else _build_without_time_dimension(held))
    return ComparedDerivedValue(name=name, results=results)


def _build_without_time_dimension(result: DerivedValueResult) -> DerivedValueResult:
    if result.value is None or Dimension.TIME not in result.value.dimensions:
        return result
    return result.model_copy(update={"value": None, "problem": _DIFFERENT_TIME_AXES})
