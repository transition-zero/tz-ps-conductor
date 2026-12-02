"""The input series, or the output series, of one stored version, copied into one
parquet object."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from pathlib import Path
from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import (
    WHOLE_AXIS,
    HeldSeries,
    SeriesIdentity,
    SeriesSelection,
    TimestepWindow,
    build_results_only_document,
    document_without_results,
    list_input_parameters,
    list_output_parameters,
)
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._handover_codec import HANDOVER_INLINE_LIMIT
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    _WANTED_FROM_THE_PREVIOUS_VERSION,
    SeriesToCopy,
    StoredSeries,
    _build_previous_version_rows_query,
    _create_wanted_sources_table,
    build_version_to_write,
    build_window_clause,
    is_a_series,
    open_series_connection,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._series_view import SERIES_VIEW
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits


def write_selected_series(
    target: StoredObject,
    selected: dict[str, Any],
    stored: StoredSeries,
    limits: DuckdbLimits,
    window: TimestepWindow = WHOLE_AXIS,
) -> tuple[HeldSeries, ...]:
    """Copy the series ``selected`` keeps into ``target``, and answer each of them with its
    own length.

    ``selected`` is what ``build_selected_inputs`` or ``build_selected_outputs`` answers
    for the stored network document, and ``stored`` the parquet that same version owns,
    holding at least the partitions ``selected`` names. A series held inline passes through
    Python, as a handover's does. ``window`` keeps the rows of those timestep indexes
    alone, so a series the window empties is answered with no row in ``target``.

    A write through the bridge commits when its stream closes, so a failure part way
    discards ``target`` before it raises.
    """
    version_to_write = build_version_to_write(selected, HANDOVER_INLINE_LIMIT)
    try:
        with open_series_connection(limits, version_to_write.series_values, target) as connection:
            kept = version_to_write.series_to_copy_from_previous_version
            query = f"SELECT * FROM {SERIES_VIEW}" + build_window_clause(window, "timestep_index")
            files = _list_the_files_holding(stored, kept)
            if files:
                copy = SeriesToCopy(stored, list(kept))
                _create_wanted_sources_table(connection, copy, _WANTED_FROM_THE_PREVIOUS_VERSION)
                query += " UNION ALL BY NAME " + _build_previous_version_rows_query(
                    stored, _WANTED_FROM_THE_PREVIOUS_VERSION, files=files, window=window
                )
            connection.execute(
                f"COPY ({query}) TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
            )
    except Exception:
        target.discard()
        raise
    return tuple(_list_held_series(selected.get("parameters") or []))


def build_window(selection: SeriesSelection | None) -> TimestepWindow:
    """No selection keeps the whole axis, as a selection of no window does."""
    return WHOLE_AXIS if selection is None else selection.window


def _list_the_files_holding(stored: StoredSeries, kept: Collection[SeriesIdentity]) -> list[Path]:
    """A read must open no other partition of a directory that holds every partition of a
    version."""
    if not kept:
        return []
    return stored.list_partition_files(
        {(identity.component_type, identity.attribute) for identity in kept}
    )


def list_held_inputs(document: dict[str, Any]) -> list[HeldSeries]:
    return _list_held_series(list_input_parameters(document))


def list_held_outputs(document: dict[str, Any]) -> list[HeldSeries]:
    return _list_held_series(list_output_parameters(document))


def _list_held_series(parameters: Iterable[Mapping[str, Any]]) -> list[HeldSeries]:
    """A series with no value is left out, because ``write_selected_series`` copies no
    row for it."""
    held = (
        HeldSeries(_build_identity(parameter), read_series_length(parameter))
        for parameter in parameters
        if is_a_series(parameter)
    )
    return [series for series in held if series.length]


def build_selected_inputs(
    document: dict[str, Any], selection: SeriesSelection | None
) -> dict[str, Any]:
    """The document keeping only the parameters ``selection`` keeps, and without its
    results unless the selection includes them."""
    if selection is not None and selection.includes_results:
        return _build_selected(dict(document), selection)
    return _build_selected(document_without_results(document), selection)


def build_selected_outputs(
    document: dict[str, Any], selection: SeriesSelection | None
) -> dict[str, Any]:
    """The document holding only its results, keeping only the parameters ``selection``
    keeps."""
    return _build_selected(build_results_only_document(document), selection)


def _build_selected(document: dict[str, Any], selection: SeriesSelection | None) -> dict[str, Any]:
    if selection is None:
        return document
    document["parameters"] = [
        parameter
        for parameter in document.get("parameters", [])
        if selection.is_selected(_build_identity(parameter))
    ]
    return document


def _build_identity(parameter: Mapping[str, Any]) -> SeriesIdentity:
    return SeriesIdentity(
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter.get("attribute", "")),
    )
