"""One formula worked out over the values a network holds, rather than over a stored
version.

A network a solve handed over has never been saved, and a draft reads series under names
no version stores, so neither can ask a warehouse for a plan's answer. The values such a
network holds become the rows of the two tables the plan names, and the statement a
warehouse runs answers them.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
from tz_ps_datawarehouse import DuckdbLimits, ExpressionRows, read_rows_aggregate
from tz_ps_expression_sql import AggregatePlan, StoredLeaf, build_series_components
from tz_ps_models import Measure, SeriesSelection

from tz_ps_conductor.derived_value_results import ReadAggregate, VersionValues

if TYPE_CHECKING:
    from collections.abc import Sequence

    import numpy.typing as npt

_TYPE = "component_type"

_NAME = "component_name"

_ATTRIBUTE = "attribute"

_MEASURE = "name"

_TIMESTEP = "timestep_index"

_VALUE = "value"


def build_held_aggregate_reader(values: VersionValues, limits: DuckdbLimits) -> ReadAggregate:
    """Each plan answered over the values ``values`` reads, within ``limits``."""
    return lambda plan: read_rows_aggregate(plan, _build_rows(plan, values), limits)


@dataclass(frozen=True)
class _ValueRows:
    """One series, or one component's rows of one measure: the three labels every row of
    it repeats, and the number of each row."""

    labels: tuple[str, str, str]
    numbers: npt.NDArray[np.float64]


def _build_rows(plan: AggregatePlan, values: VersionValues) -> ExpressionRows:
    measures = [leaf for leaf in plan.stored if leaf.is_measure]
    return ExpressionRows(
        _build_columns(_read_series_rows(plan, values), _ATTRIBUTE, has_time=True),
        _build_columns(
            _read_measure_rows(measures, values, is_over_time=True), _MEASURE, has_time=True
        ),
        _build_columns(
            _read_measure_rows(measures, values, is_over_time=False), _MEASURE, has_time=False
        ),
    )


def _build_columns(
    rows: Sequence[_ValueRows], label: str, *, has_time: bool
) -> dict[str, npt.NDArray[np.generic]] | None:
    if not rows:
        return None
    columns = {
        _TYPE: _build_labels(rows, 0),
        _NAME: _build_labels(rows, 1),
        label: _build_labels(rows, 2),
        _VALUE: np.concatenate([held.numbers for held in rows]),
    }
    if has_time:
        columns[_TIMESTEP] = np.concatenate(
            [np.arange(len(held.numbers), dtype=np.int32) for held in rows]
        )
    return columns


def _build_labels(rows: Sequence[_ValueRows], position: int) -> npt.NDArray[np.object_]:
    return np.concatenate(
        [np.full(len(held.numbers), held.labels[position], dtype=object) for held in rows]
    )


def _read_series_rows(plan: AggregatePlan, values: VersionValues) -> list[_ValueRows]:
    """Only the series the plan reads. A component that stores none carries its one number
    in the plan already, so no row stands for it here."""
    return [
        _ValueRows((identity.component_type, identity.component_name, identity.attribute), numbers)
        for (component_type, attribute), names in build_series_components(plan).items()
        for identity, numbers in values.read_series(
            SeriesSelection(
                component_types=frozenset({component_type}),
                attributes=frozenset({attribute}),
                component_names=frozenset(names),
                includes_results=True,
            )
        ).items()
    ]


def _read_measure_rows(
    leaves: Sequence[StoredLeaf], values: VersionValues, *, is_over_time: bool
) -> list[_ValueRows]:
    return [
        rows
        for measure in _list_measures(leaves, values, is_over_time=is_over_time)
        for rows in _read_one_measure_rows(measure, values)
    ]


def _list_measures(
    leaves: Sequence[StoredLeaf], values: VersionValues, *, is_over_time: bool
) -> list[Measure]:
    names = sorted({leaf.name for leaf in leaves if leaf.is_over_time is is_over_time})
    found = (values.framework.find_measure(name) for name in names)
    return [measure for measure in found if measure is not None]


def _read_one_measure_rows(measure: Measure, values: VersionValues) -> list[_ValueRows]:
    """A read with no selection names only the components the run wrote a row for, and
    leaves a timestep it wrote none at as a gap, which the statement reads as one."""
    cells = values.read_measure(measure, None)
    assert cells.components is not None, "a measure read with no selection names its rows"
    return [
        _ValueRows((component_type, name, measure.name), cells.values[row])
        for row, (component_type, name) in enumerate(
            zip(cells.component_types, cells.components, strict=True)
        )
    ]
