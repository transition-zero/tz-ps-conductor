"""The input series, or the output series, of one stored version, copied into one
parquet object."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import (
    HeldSeries,
    SeriesIdentity,
    SeriesSelection,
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
    is_a_series,
    list_parquet_series,
    open_series_connection,
    parse_partition_pairs,
    read_series_length,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import read_parquet_series_lengths
from tz_ps_datawarehouse.adapters.outbound._series_view import SERIES_VIEW
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits


@dataclass(frozen=True)
class SelectedDocument:
    """What ``build_selected_inputs`` or ``build_selected_outputs`` answers for a stored
    network document, and the length of every series the whole document sends to parquet
    in a partition the selection names, which says the file each selected series lies in."""

    selected: dict[str, Any]
    parquet_lengths: dict[SeriesIdentity, int]

    @classmethod
    def build(
        cls, document: dict[str, Any], select: Callable[[dict[str, Any]], dict[str, Any]]
    ) -> SelectedDocument:
        selected = select(document)
        return cls(
            selected, _build_lengths_of_partitions(document, parse_partition_pairs(selected))
        )

    def list_parquet_series(self) -> list[SeriesIdentity]:
        return list_parquet_series(self.selected)


def _build_lengths_of_partitions(
    document: dict[str, Any], pairs: AbstractSet[tuple[str, str]]
) -> dict[SeriesIdentity, int]:
    """Only the parameters of ``pairs``: every parameter of a document of 43,788 components
    takes 30 ms."""
    kept = [
        parameter
        for parameter in document.get("parameters") or []
        if (parameter.get("component_type"), parameter.get("attribute")) in pairs
    ]
    return read_parquet_series_lengths({"parameters": kept})


def write_selected_series(
    target: StoredObject,
    selected: SelectedDocument,
    stored: StoredSeries,
    limits: DuckdbLimits,
) -> None:
    """``stored`` is the parquet the selected document's version owns, holding at least
    the files of the series it selects. A series held inline passes through Python, as a
    handover's does.

    A write through the bridge commits when its stream closes, so a failure part way
    discards ``target`` before it raises.
    """
    version_to_write = build_version_to_write(selected.selected, HANDOVER_INLINE_LIMIT)
    try:
        with open_series_connection(limits, version_to_write.series_values, target) as connection:
            kept = version_to_write.series_to_copy_from_previous_version
            query = f"SELECT * FROM {SERIES_VIEW}"
            files = stored.list_files_holding(kept, selected.parquet_lengths) if kept else []
            if files:
                copy = SeriesToCopy(stored, list(kept))
                _create_wanted_sources_table(connection, copy, _WANTED_FROM_THE_PREVIOUS_VERSION)
                query += " UNION ALL BY NAME " + _build_previous_version_rows_query(
                    stored, _WANTED_FROM_THE_PREVIOUS_VERSION, files=files
                )
            connection.execute(
                f"COPY ({query}) TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
            )
    except Exception:
        target.discard()
        raise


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
