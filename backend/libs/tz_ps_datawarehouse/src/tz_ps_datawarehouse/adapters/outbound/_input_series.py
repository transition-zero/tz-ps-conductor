"""The input series of one stored version, copied into one parquet object."""

from __future__ import annotations

from typing import Any

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import (
    SERIES_COLUMNS,
    HeldSeries,
    SeriesIdentity,
    SeriesSelection,
    document_without_results,
)
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._handover_codec import HANDOVER_INLINE_LIMIT
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    _FORM,
    _LENGTH,
    _PARQUET,
    _VALUES,
    _WANTED_FROM_THE_PREVIOUS_VERSION,
    StoredSeries,
    _build_column_declarations,
    _build_previous_version_rows_query,
    _create_wanted_table,
    _encode_sql_literal,
    _is_a_series,
    _open_connection,
    build_version_to_write,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits


def write_input_series(
    target: StoredObject,
    document: dict[str, Any],
    stored: StoredSeries,
    limits: DuckdbLimits,
    selection: SeriesSelection | None,
) -> None:
    """``document`` is the stored network document and ``stored`` the parquet that same
    version owns. A series held inline passes through Python, as a handover's does.

    A write through the bridge commits when its stream closes, so a failure part way
    discards ``target`` before it raises.
    """
    version_to_write = build_version_to_write(
        _select_inputs(document, selection), HANDOVER_INLINE_LIMIT
    )
    try:
        with _open_connection(limits, target) as connection:
            connection.execute(f"CREATE TABLE series ({_build_column_declarations()})")
            if version_to_write.rows:
                connection.executemany(
                    f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})",
                    version_to_write.rows,
                )
            kept = version_to_write.series_to_copy_from_previous_version
            query = "SELECT * FROM series"
            if kept and stored.list_files():
                _create_wanted_table(connection, kept, _WANTED_FROM_THE_PREVIOUS_VERSION)
                query += " UNION ALL BY NAME " + _build_previous_version_rows_query(
                    stored, _WANTED_FROM_THE_PREVIOUS_VERSION
                )
            connection.execute(
                f"COPY ({query}) TO {_encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
            )
    except Exception:
        target.discard()
        raise


def list_held_series(
    document: dict[str, Any], selection: SeriesSelection | None
) -> list[HeldSeries]:
    """A series with no value is left out, because ``write_input_series`` copies no row
    for it."""
    held = (
        HeldSeries(_build_identity(parameter), _read_length(parameter))
        for parameter in _select_inputs(document, selection).get("parameters", [])
        if _is_a_series(parameter)
    )
    return [series for series in held if series.length]


def _read_length(parameter: dict[str, Any]) -> int:
    if parameter.get(_FORM) == _PARQUET:
        return int(parameter[_LENGTH])
    return len(parameter.get(_VALUES) or [])


def _select_inputs(document: dict[str, Any], selection: SeriesSelection | None) -> dict[str, Any]:
    inputs = document_without_results(document)
    if selection is None:
        return inputs
    inputs["parameters"] = [
        parameter
        for parameter in inputs.get("parameters", [])
        if selection.is_selected(_build_identity(parameter))
    ]
    return inputs


def _build_identity(parameter: dict[str, Any]) -> SeriesIdentity:
    return SeriesIdentity(
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter.get("attribute", "")),
    )
