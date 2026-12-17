"""One plan answered over rows a caller holds, rather than over the rows a version stores.

A network a solve handed over holds no stored version, a draft reads series under names no
version stores, and a write works its figures out before the version exists. None of them
can ask a backend for a plan's answer. The values each holds become the rows of the two
tables the plan names, and the same statement answers them, so a formula gives one number
whether its network is saved or not.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_expression_sql import (
    MEASURES_TABLE,
    SERIES_TABLE,
    AggregatePlan,
    StoredLeaf,
    build_aggregate_statement,
    build_empty_measures_select,
    build_empty_series_select,
    build_series_components,
)
from tz_ps_expressions import VersionValues
from tz_ps_models import Cells, Measure, SeriesSelection

from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.expression_cells import ReadCells
from tz_ps_datawarehouse.warehouse import AggregateCells

if TYPE_CHECKING:
    import duckdb
    import numpy.typing as npt

ValueColumns = Mapping[str, "npt.NDArray[Any]"]
"""One array per column of a table the plan reads, every array of one length."""

_SERIES = "held_series"

_OVER_TIME = "held_measures_over_time"

_TOTALS = "held_measure_totals"

_CODE = "series_code"

_TYPE = "component_type"

_NAME = "component_name"

_ATTRIBUTE = "attribute"

_MEASURE = "name"

_TIMESTEP = "timestep_index"

_VALUE = "value"


@dataclass(frozen=True)
class CodedRows:
    """One row of ``labels`` for each series, which its ``series_code`` names, and one row of
    ``values`` for each number, which carries the code of its series, so no label becomes
    a Python object for each number."""

    labels: ValueColumns
    values: ValueColumns


@dataclass(frozen=True)
class ExpressionRows:
    """The rows a plan reads, held by the caller rather than stored.

    ``series`` labels its series as ``SERIES_TABLE`` does, and ``measures_over_time`` and
    ``measure_totals`` as ``MEASURES_TABLE`` does. Only ``measure_totals`` holds no
    ``timestep_index``. None is a table the plan reads nothing from.
    """

    series: CodedRows | None = None
    measures_over_time: CodedRows | None = None
    measure_totals: CodedRows | None = None


def read_rows_aggregate(
    plan: AggregatePlan, rows: ExpressionRows, limits: DuckdbLimits
) -> AggregateCells:
    """Raises DivisionByZeroError where a division met a zero divisor, and
    AggregateOutOfMemoryError where the join outgrew ``limits``, as a backend's read of a
    stored version does.
    """
    from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
        build_aggregate_answer,
        read_aggregate_columns,
        validate_no_zero_divisor,
    )
    from tz_ps_datawarehouse.adapters.outbound._series_codec import _open_connection

    statement = build_aggregate_statement(plan)
    with _open_connection(limits) as connection:
        _create_views(connection, rows)
        found = read_aggregate_columns(connection, statement)
    answer = build_aggregate_answer(statement, found)
    validate_no_zero_divisor(plan, answer)
    return answer.cells


def build_held_aggregate_reader(values: VersionValues, limits: DuckdbLimits) -> ReadCells:
    """Each plan answered over the values ``values`` reads, within ``limits``. ``values``
    must not be windowed: a measure read keeps only its window, and a series read does not."""
    return lambda plan: read_rows_aggregate(plan, build_held_rows(plan, values), limits)


def build_held_rows(plan: AggregatePlan, values: VersionValues) -> ExpressionRows:
    values = values.build_at_labels(dict(plan.coordinates))
    measures = [leaf for leaf in plan.stored if leaf.is_measure]
    stepped = [leaf for leaf in measures if leaf.is_over_time]
    totals = [leaf for leaf in measures if not leaf.is_over_time]
    return ExpressionRows(
        _build_stepped_columns(_read_series_rows(plan, values), _ATTRIBUTE),
        _build_stepped_columns(_read_measure_rows(stepped, values), _MEASURE),
        _build_total_columns(_read_measure_rows(totals, values), _MEASURE),
    )


@dataclass(frozen=True)
class _ValueRows:
    """One series, or one component's rows of one measure: its three labels, and the number
    of each row."""

    labels: tuple[str, str, str]
    numbers: npt.NDArray[np.float64]


def _build_stepped_columns(rows: Sequence[_ValueRows], label: str) -> CodedRows | None:
    """One row for each timestep of each series, which ``timestep_index`` names."""
    if not rows:
        return None
    values = {
        _CODE: _build_codes(rows),
        _TIMESTEP: np.concatenate([np.arange(len(held.numbers), dtype=np.int32) for held in rows]),
        _VALUE: np.concatenate([held.numbers for held in rows]),
    }
    return CodedRows(_build_label_columns(rows, label), values)


def _build_total_columns(rows: Sequence[_ValueRows], label: str) -> CodedRows | None:
    """One row for each component, which stands for the whole horizon."""
    if not rows:
        return None
    values = {_CODE: _build_codes(rows), _VALUE: np.concatenate([held.numbers for held in rows])}
    return CodedRows(_build_label_columns(rows, label), values)


def _build_codes(rows: Sequence[_ValueRows]) -> npt.NDArray[np.int32]:
    lengths = [len(held.numbers) for held in rows]
    return np.repeat(np.arange(len(rows), dtype=np.int32), lengths)


def _build_label_columns(
    rows: Sequence[_ValueRows], label: str
) -> dict[str, npt.NDArray[np.generic]]:
    return {
        _CODE: np.arange(len(rows), dtype=np.int32),
        _TYPE: np.array([held.labels[0] for held in rows], dtype=object),
        _NAME: np.array([held.labels[1] for held in rows], dtype=object),
        label: np.array([held.labels[2] for held in rows], dtype=object),
    }


def _read_series_rows(plan: AggregatePlan, values: VersionValues) -> list[_ValueRows]:
    """Only the series the plan reads. A component that stores none carries its one number
    in the plan already, so no row stands for it here. A leaf matching no component reads
    nothing, because a selection of no names means every component."""
    return [
        _ValueRows((identity.component_type, identity.component_name, identity.attribute), numbers)
        for (component_type, attribute), names in build_series_components(plan).items()
        if names
        for identity, numbers in values.read_series(
            SeriesSelection(
                component_types=frozenset({component_type}),
                attributes=frozenset({attribute}),
                component_names=frozenset(names),
                includes_results=True,
            )
        ).items()
    ]


def _read_measure_rows(leaves: Sequence[StoredLeaf], values: VersionValues) -> list[_ValueRows]:
    by_name = _build_leaves_by_name(leaves)
    return [
        rows
        for measure in _list_measures(by_name, values)
        for rows in _read_one_measure_rows(measure, by_name[measure.name], values)
    ]


def _build_leaves_by_name(leaves: Sequence[StoredLeaf]) -> dict[str, list[StoredLeaf]]:
    by_name: dict[str, list[StoredLeaf]] = {}
    for leaf in leaves:
        by_name.setdefault(leaf.name, []).append(leaf)
    return by_name


def _list_measures(by_name: Mapping[str, object], values: VersionValues) -> list[Measure]:
    found = (values.framework.find_measure(name) for name in sorted(by_name))
    return [measure for measure in found if measure is not None]


def _read_one_measure_rows(
    measure: Measure, leaves: Sequence[StoredLeaf], values: VersionValues
) -> list[_ValueRows]:
    """Only the components the run wrote a row for, with a timestep it wrote none at left
    as a gap, which the statement reads as one."""
    cells = _read_measure_cells(measure, leaves, values)
    assert cells.components is not None, "a measure read names the rows it holds"
    return [
        _ValueRows((component_type, name, measure.name), cells.values[row])
        for row, (component_type, name) in enumerate(
            zip(cells.component_types, cells.components, strict=True)
        )
    ]


def _read_measure_cells(
    measure: Measure, leaves: Sequence[StoredLeaf], values: VersionValues
) -> Cells:
    """Each leaf joins its rows through its own components, so a measure every leaf of
    which a selection narrows reads only those components."""
    if not all(leaf.is_selected for leaf in leaves):
        return values.read_measure(measure, None)
    keys = {(key.component_type, key.name) for leaf in leaves for key in leaf.components}
    return values.read_written_measure(measure, sorted(keys))


def _create_views(connection: duckdb.DuckDBPyConnection, rows: ExpressionRows) -> None:
    series = _build_series_select(connection, rows.series)
    connection.execute(f"CREATE VIEW {SERIES_TABLE} AS {series}")
    measures = _build_measures_select(connection, rows)
    connection.execute(f"CREATE VIEW {MEASURES_TABLE} AS {measures}")


def _build_series_select(connection: duckdb.DuckDBPyConnection, series: CodedRows | None) -> str:
    if series is None:
        return build_empty_series_select()
    return _build_labelled_select(connection, _SERIES, series, _ATTRIBUTE)


def _build_measures_select(connection: duckdb.DuckDBPyConnection, rows: ExpressionRows) -> str:
    named = ((_OVER_TIME, rows.measures_over_time), (_TOTALS, rows.measure_totals))
    parts = [
        _build_labelled_select(connection, name, held, _MEASURE)
        for name, held in named
        if held is not None
    ]
    if not parts:
        return build_empty_measures_select()
    return " UNION ALL BY NAME ".join(parts)


def _build_labelled_select(
    connection: duckdb.DuckDBPyConnection, name: str, rows: CodedRows, label: str
) -> str:
    connection.register(f"{name}_labels", dict(rows.labels))
    connection.register(f"{name}_values", dict(rows.values))
    timestep = f"numbers.{_TIMESTEP}" if _TIMESTEP in rows.values else "NULL::INTEGER"
    return (
        f"SELECT labels.{_TYPE}, labels.{_NAME}, labels.{label}, "
        f"{timestep} AS {_TIMESTEP}, numbers.{_VALUE} "
        f"FROM {name}_values AS numbers JOIN {name}_labels AS labels USING ({_CODE})"
    )
