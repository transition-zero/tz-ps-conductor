"""A run's measures as ``POST /runs/{id}/measures:query`` answers them."""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from tz_ps_expressions import Measure, find_measure, list_framework_measures
from tz_ps_models import RunValueGroup, RunValuesQuery, RunValueTable

from tz_ps_http.schemas import MeasureQuery, MeasureRow, MeasureValues, RunMeasures


def build_run_values_query(body: MeasureQuery) -> RunValuesQuery:
    return RunValuesQuery(
        names=frozenset(body.measures),
        filters={key: frozenset(values) for key, values in body.filters.items()},
        group_by=tuple(body.group_by),
        is_over_time=body.over_time,
    )


def build_run_measures(
    run_id: str, body: MeasureQuery, table: RunValueTable, measures_computing: Sequence[str]
) -> RunMeasures:
    """Every measure asked for, or every one the run's framework provides, each with its
    unit, whether or not the run holds any of it."""
    measures = [
        measure for name in body.measures if (measure := find_measure(name)) is not None
    ] or list_framework_measures(table.framework_name)
    return RunMeasures(
        run_id=run_id,
        timesteps=list(table.timesteps),
        group_by=list(body.group_by),
        measures=[_build_measure_values(measure, body, table) for measure in measures],
        measures_computing=list(measures_computing),
    )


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
