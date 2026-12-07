"""Each headline figure a write can fill, worked out over the document it is about to
store (#2801, decisions 12 and 24), with the statement that answers a stored version's
formulas."""

from __future__ import annotations

import logging
import math
from collections.abc import Mapping
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import Any, Final

import numpy as np
from tz_ps_expression_sql import (
    AggregatePlan,
    UnsupportedPart,
    build_aggregate_plan,
    build_grouped_plan,
)
from tz_ps_expressions import (
    MAX_EXPRESSION_CELLS,
    Expression,
    FigureRow,
    OtherRows,
    RunValuesReader,
    SeriesValuesReader,
    StoredFigure,
    VersionValues,
    build_derived_shape,
    build_figure_key,
    build_version_values,
    calculate_cell_count,
    find_stored_figure,
    has_a_measure_read,
    has_a_series_read,
    list_framework_figures,
    list_measure_reads,
    parse_derived_value,
)
from tz_ps_models import (
    MAX_FIGURE_ROWS,
    Aggregate,
    Figure,
    FloatArray,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
)
from tz_ps_models.expressions import Cells
from tz_ps_models.network import NetworkModel, list_component_keys

from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.expression_cells import ReadCells, read_expression_cells
from tz_ps_datawarehouse.held_expressions import build_held_aggregate_reader
from tz_ps_datawarehouse.warehouse import AggregateCell

logger = logging.getLogger(__name__)

_METADATA = "metadata"
_FRAMEWORK_NAME = "framework_name"
_TIMESTEPS = "timesteps"


def _build_refusals() -> tuple[type[BaseException], ...]:
    """What a figure no write can answer raises: the engine's own refusals and a value the
    source does not hold are ValueError and RuntimeError, and a measure read that outgrows
    its memory limit is DuckDB's. Each one answers the same on the next pass, so the entry
    is stored as worked out and holds no value. A refusal never fails the write.

    DuckDB is imported here, not at module level: building a warehouse must load no driver,
    which `libs/tz_ps_datawarehouse/tests/test_import_isolation.py` holds. An `except`
    clause reads this only when something raises. This package declares no driver, so a
    deployment without one still refuses a figure rather than raising while Python
    resolves that clause.
    """
    try:
        import duckdb
    except ModuleNotFoundError:
        return (ValueError, RuntimeError)
    return (ValueError, RuntimeError, duckdb.OutOfMemoryException)


def _build_read_failures() -> tuple[type[BaseException], ...]:
    """What a read that could answer on another pass raises: a full disk, an unreadable
    file and a lost connection are all DuckDB's. The entry is stored as fillable, so the
    filling job reads it again once storage recovers. Without this a passing failure would
    leave the figure unanswered until its definition moved.
    """
    try:
        import duckdb
    except ModuleNotFoundError:
        return ()
    return (duckdb.Error,)


def build_document_with_figures(
    document: Mapping[str, Any],
    *,
    read_series: SeriesValuesReader | None,
    read_run_values: RunValuesReader | None,
    fills_results: bool,
    limits: DuckdbLimits,
    computed_measures: frozenset[str] | None = None,
    network: NetworkModel | None = None,
) -> dict[str, Any]:
    """``document`` with each figure its framework provides in its metadata, as the stored
    network document the version will hold.

    ``fills_results`` says that this write carries a successful solve's results, which a
    result figure needs. An input figure reads the version with its results hidden,
    whether the version holds a solve or not (decision 22 of #2801).

    A None reader is a write that cannot read what it names: a figure that needs it is
    stored as not worked out, for the filling job to answer.

    ``network`` is the model ``document`` was serialized from, where the caller holds it.
    ``limits`` bounds the DuckDB session each figure's statement runs in.
    """
    built = dict(document)
    metadata = {
        **(built.get(_METADATA) or {}),
        **build_figure_metadata(
            document,
            read_series=read_series,
            read_run_values=read_run_values,
            fills_results=fills_results,
            limits=limits,
            computed_measures=computed_measures,
            network=network,
        ),
    }
    built[_METADATA] = metadata
    return built


def _find_version_values(
    document: Mapping[str, Any],
    read_series: SeriesValuesReader | None,
    read_run_values: RunValuesReader | None,
    fills_results: bool,
    network: NetworkModel | None,
) -> VersionValues | None:
    """None where no figure can be worked out from this document.

    The warehouse stores a component the framework's own model refuses, such as a Load
    with no bus, so the model this parse builds can be refused for a document the write
    accepts. A figure is never worth failing a write for, so the version stores a figure
    with no value, which the filling job does not answer again until the figure's
    definition changes.
    """
    try:
        return build_version_values(
            document,
            read_series or _read_no_series,
            read_run_values or _read_no_run_values,
            is_solved=fills_results,
            network=network,
        )
    except _build_refusals() as refusal:
        logger.warning("no figure is worked out for this version: %s", refusal)
        return None


def build_figure_metadata(
    document: Mapping[str, Any],
    *,
    read_series: SeriesValuesReader | None,
    read_run_values: RunValuesReader | None,
    fills_results: bool,
    limits: DuckdbLimits,
    computed_measures: frozenset[str] | None = None,
    network: NetworkModel | None = None,
) -> dict[str, str]:
    """One metadata entry for each figure this write fills.

    A figure this write cannot read, because it names a series or a measure the write does
    not hold, keeps the entry the document already carries for it under the same hash. So
    a version that takes its parent's figures whole keeps them, and a version that holds
    none stores "not worked out" for the filling job to answer.
    """
    framework = str(document.get(_FRAMEWORK_NAME) or "")
    wanted = list_framework_figures(framework)
    if not wanted:
        return {}
    values = _find_version_values(document, read_series, read_run_values, fills_results, network)
    if values is None:
        # The framework answers no value lookup for this document, as a host without that
        # framework installed does. A figure the document already answers is kept, as
        # decision 24 asks; the rest are marked, or the caller reads this version for ever.
        return {
            build_figure_key(figure.name): StoredFigure(
                None, 0, figure.hash_definition()
            ).serialize()
            for figure in wanted
            if fills_results or not figure.is_result_figure
            if not _holds_figure(document, figure)
        }
    sources = _FigureSources(
        document,
        values,
        values.build_without_results(),
        has_series=read_series is not None,
        has_measures=read_run_values is not None,
        computed_measures=computed_measures,
    )
    counts = _calculate_component_counts(document)
    steps = len(document.get(_TIMESTEPS) or ())
    built: dict[str, str] = {}
    for figure in wanted:
        if figure.is_result_figure and not fills_results:
            continue
        if _holds_figure(document, figure):
            # Decision 24 of #2801: the document this write stores already answers the
            # figure under the same hash, so nothing is worked out and nothing replaces it.
            continue
        stored = _calculate_figure_entry(figure, sources, steps, counts, limits)
        built[build_figure_key(figure.name)] = stored.serialize()
    return built


def _holds_figure(document: Mapping[str, Any], figure: Figure) -> bool:
    """Whether the document already answers the figure, so this write keeps its entry.

    A marker left by a write that could not read the figure's inputs is not an answer: a
    write that can read them works it out instead of carrying the marker forward.
    """
    held = (document.get(_METADATA) or {}).get(build_figure_key(figure.name))
    if not isinstance(held, str):
        return False
    stored = find_stored_figure(held, is_grouped=figure.is_grouped)
    if stored is None or stored.is_fillable:
        return False
    return stored.definition_hash == figure.hash_definition()


def _read_no_series(selection: SeriesSelection) -> dict[SeriesIdentity, FloatArray]:
    return {}


def _read_no_run_values(query: RunValuesQuery) -> RunValueTable:
    return RunValueTable("", (), ())


class _Unread(StrEnum):
    """Why a write cannot answer a figure, which decides whether the filling job comes
    back to it."""

    NO_READER_HERE = "no_reader_here"
    """This write holds no reader for a series or a measure the figure names. The filling
    job holds both, so it answers the figure later."""
    NEVER_COMPUTED = "never_computed"
    """The run that wrote this version's values computed none of a measure the figure
    names. No later pass changes that, so the figure stays unanswered."""


@dataclass(frozen=True)
class _FigureSources:
    document: Mapping[str, Any]
    solved: VersionValues
    without_results: VersionValues
    has_series: bool
    has_measures: bool
    computed_measures: frozenset[str] | None = None
    """The measures the write's run values record as computed, or None where the write
    cannot say. A measure outside the set read nothing."""

    def find_unread(self, expression: Expression, figure: Figure) -> _Unread | None:
        """What this write cannot read of everything the figure names, or None where it
        reads it all. A write that holds the document alone answers a figure over the
        document alone."""
        source = self.solved if figure.is_result_figure else self.without_results
        if not self.has_series and has_a_series_read(expression, source):
            return _Unread.NO_READER_HERE
        if not self.has_measures:
            if has_a_measure_read(expression, source.framework):
                return _Unread.NO_READER_HERE
            return None
        if self.computed_measures is None:
            return None
        if list_measure_reads(expression, source.framework) <= self.computed_measures:
            return None
        return _Unread.NEVER_COMPUTED


def _calculate_figure_entry(
    figure: Figure,
    sources: _FigureSources,
    timestep_count: int,
    component_counts: Mapping[str, int],
    limits: DuckdbLimits,
) -> StoredFigure:
    digest = figure.hash_definition()
    source = sources.solved if figure.is_result_figure else sources.without_results
    try:
        expression = parse_derived_value(figure.expression)
        unread = sources.find_unread(expression, figure)
        if unread is not None:
            logger.info(
                "figure %r reads a series or a measure that this write cannot, so it is not "
                "worked out (%s)",
                figure.name,
                unread.value,
            )
            return StoredFigure(None, 0, digest, is_fillable=unread is _Unread.NO_READER_HERE)
        count = calculate_cell_count(
            expression, source, timestep_count=timestep_count, component_counts=component_counts
        )
        if count > MAX_EXPRESSION_CELLS:
            logger.info(
                "figure %r reads %d values, more than the %d a write stores, so it is not "
                "worked out",
                figure.name,
                count,
                MAX_EXPRESSION_CELLS,
            )
            return StoredFigure(None, 0, digest)
        return _calculate_figure_value(
            figure, expression, source, build_held_aggregate_reader(source, limits), digest
        )
    except _build_refusals() as refusal:
        logger.warning("figure %r is not worked out: %s", figure.name, refusal)
        return StoredFigure(None, 0, digest)
    except _build_read_failures() as unreadable:
        logger.warning(
            "figure %r could not be read, so the filling job answers it: %s",
            figure.name,
            unreadable,
        )
        return StoredFigure(None, 0, digest, is_fillable=True)


def _calculate_figure_value(
    figure: Figure,
    expression: Expression,
    source: VersionValues,
    read_aggregate: ReadCells,
    digest: str,
) -> StoredFigure:
    # The compiler asserts what this check refuses, so the check must run first.
    build_derived_shape(expression, source, source.framework)
    plan = build_aggregate_plan(expression, source)
    if isinstance(plan, UnsupportedPart):
        logger.warning("figure %r compiles to no statement: %s", figure.name, plan.reason)
        return StoredFigure(None, 0, digest)
    if figure.is_grouped:
        return _build_grouped_figure(
            figure, read_expression_cells(plan, read_aggregate), source, digest
        )
    found = _find_one_number(plan, read_aggregate)
    if found is None:
        # A scalar figure's own expression reduces every axis (decision 17 of #2801), so
        # a declaration that does not is a fault in the registry, not in this version.
        logger.warning("figure %r answers a grid rather than one number", figure.name)
        return StoredFigure(None, 0, digest)
    if found.value is None or not found.is_held:
        return StoredFigure(None, found.cell_count, digest)
    if not math.isfinite(found.value):
        # JSON holds no infinity, and the caller serializes outside its own refusal, so a
        # non-finite value here would fail the whole version write.
        logger.warning(
            "figure %r answers %s, which no stored figure holds", figure.name, found.value
        )
        return StoredFigure(None, 0, digest)
    return StoredFigure(found.value, found.cell_count, digest)


def _find_one_number(plan: AggregatePlan, read_aggregate: ReadCells) -> AggregateCell | None:
    """The one number a formula answers, None where it answers a grid. Arithmetic over
    reductions that each reduce every axis states no reduction of its own, and still
    leaves no axis."""
    if plan.reduction is not None:
        return read_aggregate(plan).read_one()
    if plan.has_components or plan.has_time:
        return None
    cells = read_aggregate(build_grouped_plan(plan, "sum", (), 1))
    # A group that holds no cell answers no row.
    return cells.read_one() if len(cells) else _NO_CELL


_NO_CELL: Final = AggregateCell(None, None, None, False, 0, None)


def _build_grouped_figure(
    figure: Figure, cells: Cells, source: VersionValues, digest: str
) -> StoredFigure:
    """One row for each value of the figure's key, and the same reduction over every row
    as the figure's total (decision 17 of #2801). The rows are the largest by absolute
    value, and the cap of decision 18 sums the rest into ``other_rows``."""
    aggregate = figure.aggregate
    if cells.components is None or figure.group_by is None or aggregate is None:
        # A grouped figure declares a key, an aggregate and an expression that reduces
        # nothing, so one that answers no component is a fault in the registry.
        logger.warning("figure %r is declared grouped but answers no component", figure.name)
        return StoredFigure(None, 0, digest)
    keys = _read_key_values(figure.group_by, cells, source)
    # A cell no stored figure can hold is left out, as the reader this replaces left out a
    # non-finite capacity: one such component must not cost the figure every other row.
    cells = _build_cells_without_non_finite_values(cells)
    held = int(cells.is_held.sum())
    rows = _build_rows_by_group(keys, cells, aggregate)
    if not rows:
        # No held cell, so the answer is the aggregate's own over nothing: a sum of nothing
        # is zero, which decision 12 tells from a true zero by the held count. Every other
        # aggregate answers nothing, and a reader then reads decision 10's refusal.
        return StoredFigure(_calculate_empty_reduction(aggregate), held, digest, ())
    total = _calculate_reduction(cells.values[cells.is_held], aggregate)
    kept, dropped = _build_capped_rows(rows)
    if not _holds_finite_numbers(total, kept, dropped):
        # JSON holds no infinity, and the caller serializes outside its own refusal.
        logger.warning("figure %r answers a value no stored figure holds", figure.name)
        return StoredFigure(None, 0, digest)
    return StoredFigure(total, held, digest, kept, dropped)


def _build_cells_without_non_finite_values(cells: Cells) -> Cells:
    return replace(cells, is_held=cells.is_held & np.isfinite(cells.values))


def _calculate_empty_reduction(aggregate: Aggregate) -> float | None:
    return 0.0 if aggregate is Aggregate.SUM else None


def _holds_finite_numbers(
    total: float, rows: tuple[FigureRow, ...], dropped: OtherRows | None
) -> bool:
    held = [total, *(row.value for row in rows)]
    if dropped is not None:
        held.append(dropped.value)
    return all(math.isfinite(value) for value in held)


def _read_key_values(key: str, cells: Cells, source: VersionValues) -> tuple[str | None, ...]:
    """What the key reads for each row's component. A figure's key is declared in the
    registry, so it needs none of the checks a client's query takes."""
    assert cells.components is not None
    read: list[str | None] = [None] * len(cells.components)
    for component_type in dict.fromkeys(cells.component_types):
        rows = [row for row, kind in enumerate(cells.component_types) if kind == component_type]
        names = [cells.components[row] for row in rows]
        for row, value in zip(
            rows, source.read_references(component_type, key, names), strict=True
        ):
            read[row] = value
    return tuple(read)


def _build_rows_by_group(
    keys: tuple[str | None, ...], cells: Cells, aggregate: Aggregate
) -> list[FigureRow]:
    """One row for each key value that holds a cell, in the order the key values first
    appear, so a reader sees the same order twice.

    One pass over the grid, not one for each key value: a network of a carrier for each of
    50,000 components would otherwise read 2.5 billion cells on the write path.
    """
    held: dict[str | None, list[FloatArray]] = {}
    for row, key in enumerate(keys):
        values = cells.values[row][cells.is_held[row]]
        if values.size:
            held.setdefault(key, []).append(values)
    return [
        FigureRow(key, _calculate_reduction(np.concatenate(parts), aggregate))
        for key, parts in held.items()
    ]


def _calculate_reduction(values: FloatArray, aggregate: Aggregate) -> float:
    match aggregate:
        case Aggregate.SUM:
            return float(values.sum())
        case Aggregate.MEAN:
            return float(values.mean())
        case Aggregate.MAX:
            return float(values.max())
        case Aggregate.MIN:
            return float(values.min())
        case Aggregate.COUNT:
            return float(values.size)


def _build_capped_rows(
    rows: list[FigureRow],
) -> tuple[tuple[FigureRow, ...], OtherRows | None]:
    """The largest rows by absolute value, and what the cap dropped. The figure's own
    total is exact whatever this drops."""
    if len(rows) <= MAX_FIGURE_ROWS:
        return tuple(rows), None
    largest = sorted(rows, key=lambda row: abs(row.value), reverse=True)
    kept, dropped = largest[:MAX_FIGURE_ROWS], largest[MAX_FIGURE_ROWS:]
    order = {row.key: index for index, row in enumerate(rows)}
    return (
        tuple(sorted(kept, key=lambda row: order[row.key])),
        OtherRows(len(dropped), float(sum(row.value for row in dropped))),
    )


def _calculate_component_counts(document: Mapping[str, Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for component_type, _ in list_component_keys(document):
        counts[component_type] = counts.get(component_type, 0) + 1
    return counts


__all__ = [
    "build_document_with_figures",
    "build_figure_metadata",
]
