"""The measures of one stored version, as the two measure queries answer them."""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from fastapi.exceptions import RequestValidationError
from tz_ps_models import (
    Framework,
    Measure,
    MeasureFailure,
    RunValueGroup,
    RunValuesQuery,
    RunValueTable,
)

from tz_ps_conductor.measures_backfill import UnavailableMeasureReason
from tz_ps_http.schemas import (
    MeasureQuery,
    MeasureRow,
    MeasureValues,
    NetworkMeasures,
    RunMeasures,
    UnavailableMeasure,
)


def build_run_values_query(body: MeasureQuery) -> RunValuesQuery:
    return RunValuesQuery(
        names=frozenset(body.measures),
        filters={key: frozenset(values) for key, values in body.filters.items()},
        group_by=tuple(body.group_by),
        is_over_time=body.over_time,
        coordinates=body.coordinates,
    )


def build_unavailable_measures(failures: Sequence[MeasureFailure]) -> list[UnavailableMeasure]:
    return [
        UnavailableMeasure(
            name=failure.measure,
            reason=UnavailableMeasureReason.BACKFILL_FAILED,
            detail=f"Working it out from the stored results failed: {failure.reason}",
        )
        for failure in failures
    ]


def validate_declared_measures(names: Sequence[str], frameworks: Sequence[Framework]) -> None:
    """Raises the 422 of an invalid body for each name none of ``frameworks`` declares."""
    undeclared = [
        name
        for name in names
        if all(framework.find_measure(name) is None for framework in frameworks)
    ]
    if undeclared:
        raise RequestValidationError(
            [
                {
                    "loc": ("body", "measures"),
                    "msg": f"no measure is called {', '.join(map(repr, undeclared))}",
                    "type": "value_error",
                }
            ]
        )


def build_run_measures(
    run_id: str,
    body: MeasureQuery,
    table: RunValueTable,
    framework: Framework,
    measures_computing: Sequence[str],
    measures_unavailable: Sequence[UnavailableMeasure],
) -> RunMeasures:
    """Each measure asked for that the run's framework declares, or every one it declares
    where none is asked for, each with its unit, whether or not the run holds any of it."""
    return RunMeasures(
        run_id=run_id,
        timesteps=list(table.timesteps),
        group_by=list(body.group_by),
        measures=_build_asked_measures(body, table, framework),
        measures_computing=list(measures_computing),
        measures_unavailable=list(measures_unavailable),
    )


def build_network_measures(
    version_id: str,
    body: MeasureQuery,
    table: RunValueTable,
    framework: Framework,
    measures_computing: Sequence[str],
    measures_unavailable: Sequence[UnavailableMeasure],
) -> NetworkMeasures:
    """Each measure asked for that the version's framework declares, or every one it
    declares where none is asked for, each with its unit, whether or not the version holds
    any of it."""
    return NetworkMeasures(
        version_id=version_id,
        timesteps=list(table.timesteps),
        group_by=list(body.group_by),
        measures=_build_asked_measures(body, table, framework),
        measures_computing=list(measures_computing),
        measures_unavailable=list(measures_unavailable),
    )


def _build_asked_measures(
    body: MeasureQuery, table: RunValueTable, framework: Framework
) -> list[MeasureValues]:
    measures = (
        [measure for name in body.measures if (measure := framework.find_measure(name))]
        if body.measures
        else list(framework.measures)
    )
    return [_build_measure_values(measure, body, table) for measure in measures]


def _build_measure_values(
    measure: Measure, body: MeasureQuery, table: RunValueTable
) -> MeasureValues:
    return MeasureValues(
        name=measure.name,
        unit=measure.unit,
        dimensions=list(measure.dimensions),
        rows=[
            _build_row(body.group_by, group) for group in table.groups if group.name == measure.name
        ],
    )


def _build_row(keys: list[str], group: RunValueGroup) -> MeasureRow:
    # A solve computes each measure at every timestep, so a gap is a fault that the
    # row's validation raises rather than a value the contract carries.
    return MeasureRow(
        group=dict(zip(keys, group.group, strict=True)),
        total=group.total,
        values=None if group.values is None else cast(list[float], list(group.values)),
    )
