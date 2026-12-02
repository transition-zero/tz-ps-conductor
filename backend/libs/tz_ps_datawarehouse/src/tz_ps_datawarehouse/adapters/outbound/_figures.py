"""Each headline figure worked out over the version a write is about to store, and stored
in that version's metadata (#2801)."""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import numpy as np
from tz_ps_expressions import (
    MAX_EXPRESSION_CELLS,
    Expression,
    Figure,
    RunValuesReader,
    SeriesValuesReader,
    VersionValues,
    build_version_values,
    calculate_cell_count,
    calculate_figure,
    has_a_measure_read,
    has_a_series_read,
    list_framework_figures,
    list_measure_reads,
    parse_derived_value,
)
from tz_ps_models import (
    FloatArray,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
)
from tz_ps_models.network import list_component_keys

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    SeriesReader,
    StoredSeries,
    build_parameter_identity,
    is_a_series,
)

logger = logging.getLogger(__name__)

_FIGURE_PREFIX = "figure:"
_METADATA = "metadata"
_PARAMETERS = "parameters"
_VALUES = "values"
_FRAMEWORK_NAME = "framework_name"
_TIMESTEPS = "timesteps"


def _build_refusals() -> tuple[type[BaseException], ...]:
    """What a figure the write cannot answer raises: the engine's own refusals and a value
    the source does not hold are ValueError and RuntimeError, and a measure read that
    outgrows its memory limit is DuckDB's. A refusal stores "not worked out" and never
    fails the write.

    DuckDB is imported here, not at module level: building a warehouse must load no driver,
    which `tests/test_import_isolation.py` holds. An `except` clause reads this only when
    something raises.
    """
    import duckdb

    return (ValueError, RuntimeError, duckdb.Error)


def build_figure_key(name: str) -> str:
    return f"{_FIGURE_PREFIX}{name}"


def find_stored_figure(text: str) -> StoredFigure | None:
    """None for text no release of this code wrote, so a reader shows a dash rather than
    failing on a value another version of the shape left behind."""
    try:
        held = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not isinstance(held, Mapping) or not isinstance(held.get("hash"), str):
        return None
    value = held.get("value")
    if value is not None and not isinstance(value, (int, float)):
        return None
    count = held.get("held_cells")
    return StoredFigure(
        None if value is None else float(value),
        int(count) if isinstance(count, int) else 0,
        str(held["hash"]),
    )


@dataclass(frozen=True)
class StoredFigure:
    """One figure as the version's metadata holds it. ``value`` is None for a figure the
    write did not work out, which the hash still names."""

    value: float | None
    held_cells: int
    expression_hash: str

    def serialize(self) -> str:
        return json.dumps(
            {
                "value": self.value,
                "held_cells": self.held_cells,
                "hash": self.expression_hash,
                "rows": None,
            },
            allow_nan=False,
        )


def build_document_with_figures(
    document: Mapping[str, Any],
    *,
    read_series: SeriesValuesReader | None,
    read_run_values: RunValuesReader | None,
    fills_results: bool,
    computed_measures: frozenset[str] | None = None,
) -> dict[str, Any]:
    """``document`` with each figure its framework provides in its metadata, as the stored
    network document the version will hold.

    ``fills_results`` says that this write carries a successful solve's results, which a
    result figure needs. An input figure reads the version with its results hidden,
    whether the version holds a solve or not (decision 22 of #2801).

    A None reader is a write that cannot read what it names: a figure that needs it is
    stored as not worked out, for the filling job to answer.
    """
    built = dict(document)
    metadata = {
        **(built.get(_METADATA) or {}),
        **build_figure_metadata(
            document,
            read_series=read_series,
            read_run_values=read_run_values,
            fills_results=fills_results,
            computed_measures=computed_measures,
        ),
    }
    built[_METADATA] = metadata
    return built


def _find_version_values(
    document: Mapping[str, Any],
    read_series: SeriesValuesReader | None,
    read_run_values: RunValuesReader | None,
    fills_results: bool,
) -> VersionValues | None:
    """None where no figure can be worked out from this document.

    The warehouse stores a component the framework's own model refuses, such as a Load
    with no bus, so the model this parse builds can be refused for a document the write
    accepts. A figure is never worth failing a write for, so the version stores no figure
    and the filling job answers it later.
    """
    try:
        return build_version_values(
            document,
            read_series or _read_no_series,
            read_run_values or _read_no_run_values,
            is_solved=fills_results,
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
    computed_measures: frozenset[str] | None = None,
) -> dict[str, str]:
    """One metadata entry for each figure this write fills.

    A figure this write cannot read, because it names a series or a measure the write does
    not hold, keeps the entry the document already carries for it under the same hash. So
    a version that takes its parent's figures whole keeps them, and a version that holds
    none stores "not worked out" for the filling job to answer.
    """
    framework = str(document.get(_FRAMEWORK_NAME) or "")
    wanted = [figure for figure in list_framework_figures(framework) if not figure.is_grouped]
    if not wanted:
        return {}
    values = _find_version_values(document, read_series, read_run_values, fills_results)
    if values is None:
        return {}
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
        stored = _calculate_figure_entry(figure, sources, framework, steps, counts)
        built[build_figure_key(figure.name)] = stored.serialize()
    return built


def _holds_figure(document: Mapping[str, Any], figure: Figure) -> bool:
    held = (document.get(_METADATA) or {}).get(build_figure_key(figure.name))
    if not isinstance(held, str):
        return False
    stored = find_stored_figure(held)
    return stored is not None and stored.expression_hash == figure.hash_expression()


def _read_no_series(selection: SeriesSelection) -> dict[SeriesIdentity, FloatArray]:
    return {}


def _read_no_run_values(query: RunValuesQuery) -> RunValueTable:
    return RunValueTable("", (), ())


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

    def can_answer(self, expression: Expression, figure: Figure) -> bool:
        """Whether this write reads everything the figure names. A write that holds the
        document alone answers a figure over the document alone."""
        source = self.solved if figure.is_result_figure else self.without_results
        if not self.has_series and has_a_series_read(expression, source):
            return False
        if not self.has_measures:
            return not has_a_measure_read(expression)
        if self.computed_measures is None:
            return True
        return list_measure_reads(expression) <= self.computed_measures


def _calculate_figure_entry(
    figure: Figure,
    sources: _FigureSources,
    framework: str,
    timestep_count: int,
    component_counts: Mapping[str, int],
) -> StoredFigure:
    digest = figure.hash_expression()
    source = sources.solved if figure.is_result_figure else sources.without_results
    try:
        expression = parse_derived_value(figure.expression)
        if not sources.can_answer(expression, figure):
            logger.info(
                "figure %r reads a series or a measure that this write cannot, so it is not "
                "worked out",
                figure.name,
            )
            return StoredFigure(None, 0, digest)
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
        return _calculate_figure_value(figure, expression, source, framework, digest)
    except _build_refusals() as refusal:
        logger.warning("figure %r is not worked out: %s", figure.name, refusal)
        return StoredFigure(None, 0, digest)


def _calculate_figure_value(
    figure: Figure,
    expression: Expression,
    source: VersionValues,
    framework: str,
    digest: str,
) -> StoredFigure:
    answer = calculate_figure(expression, source, framework)
    cells = answer.cells
    if cells.values.shape != (1, 1):
        # A scalar figure's own expression reduces every axis (decision 17 of #2801), so
        # a declaration that does not is a fault in the registry, not in this version.
        logger.warning(
            "figure %r answers a grid of %s rather than one number", figure.name, cells.values.shape
        )
        return StoredFigure(None, 0, digest)
    if not bool(cells.is_held[0][0]):
        return StoredFigure(None, answer.held_cells, digest)
    value = float(cells.values[0][0])
    if not math.isfinite(value):
        # JSON holds no infinity, and the caller serializes outside its own refusal, so a
        # non-finite value here would fail the whole version write.
        logger.warning("figure %r answers %s, which no stored figure holds", figure.name, value)
        return StoredFigure(None, 0, digest)
    return StoredFigure(value, answer.held_cells, digest)


def _calculate_component_counts(document: Mapping[str, Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for component_type, _ in list_component_keys(document):
        counts[component_type] = counts.get(component_type, 0) + 1
    return counts


@dataclass(frozen=True)
class WrittenSeries:
    """The series the version a write is about to store will hold.

    No one field of a save names them: the document carries the short ones itself, the
    long ones are in memory or in the incoming parquet, and a series the version keeps
    from its parent is in the parent's. A figure that reads a series reads it from here.
    """

    document: Mapping[str, Any]
    series_values: Mapping[SeriesIdentity, FloatArray] | None = None
    incoming: SeriesReader | None = None
    carried_from: StoredSeries | None = None
    removed: frozenset[SeriesIdentity] = frozenset()
    kept_timesteps: Sequence[int] | None = None
    """The timesteps a slice keeps, which the parent's parquet still holds in full."""
    sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None
    """The series a renamed component's series takes its rows from, in the parent's."""

    def read(self, selection: SeriesSelection) -> dict[SeriesIdentity, FloatArray]:
        """Each source in turn, the nearest to this write first: a series this write
        carries replaces the one the parent's document still holds for it."""
        wanted = [
            identity for identity in self._list_identities() if selection.is_selected(identity)
        ]
        if not wanted:
            return {}
        found = {
            identity: array
            for identity in wanted
            if (array := (self.series_values or {}).get(identity)) is not None
        }
        for read in (self._read_incoming, self._read_inline_of, self._read_from_the_parent):
            missing = [identity for identity in wanted if identity not in found]
            if missing:
                found.update(read(missing))
        return found

    def _read_incoming(self, wanted: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        return {} if self.incoming is None else self.incoming.read_values(wanted)

    def _read_inline_of(self, wanted: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        inline = self._read_inline()
        return {
            identity: array for identity in wanted if (array := inline.get(identity)) is not None
        }

    def _list_identities(self) -> list[SeriesIdentity]:
        """The document names the series it carries itself, and a solver's topology
        document names none of the series it wrote: `build_output_document` leaves each one
        to the parquet, which the writer discovers after this runs. So the incoming reader
        is asked for its own identities as well."""
        held = [
            identity
            for parameter in self.document.get(_PARAMETERS) or []
            if is_a_series(parameter)
            if (identity := build_parameter_identity(parameter)) not in self.removed
        ]
        return list(
            dict.fromkeys(
                [*held, *(key for key in self._incoming_identities if key not in self.removed)]
            )
        )

    @cached_property
    def _incoming_identities(self) -> tuple[SeriesIdentity, ...]:
        """Read once: `read_lengths` groups over the whole parquet, and the engine asks for
        values once for each component type and attribute a figure reads."""
        return () if self.incoming is None else tuple(self.incoming.read_lengths())

    def _read_inline(self) -> dict[SeriesIdentity, FloatArray]:
        """A series short enough to stay in the document holds its own numbers there."""
        return {
            build_parameter_identity(parameter): np.asarray(parameter[_VALUES], dtype=np.float64)
            for parameter in self.document.get(_PARAMETERS) or []
            if is_a_series(parameter) and parameter.get(_VALUES) is not None
        }

    def _read_from_the_parent(
        self, wanted: Sequence[SeriesIdentity]
    ) -> dict[SeriesIdentity, FloatArray]:
        if self.carried_from is None:
            return {}
        sources = {identity: (self.sources or {}).get(identity, identity) for identity in wanted}
        found = self.carried_from.read_values(list(sources.values()))
        kept = None if self.kept_timesteps is None else list(self.kept_timesteps)
        return {
            identity: array if kept is None else array[kept]
            for identity, source in sources.items()
            if (array := found.get(source)) is not None
        }


__all__ = [
    "StoredFigure",
    "WrittenSeries",
    "build_document_with_figures",
    "build_figure_key",
    "build_figure_metadata",
    "find_stored_figure",
]
