"""One attribute's series across a set of components as the wide CSV the frontend's
``writeWideCsv`` writes, byte for byte, so the file reads back through its import as all
unchanged. DuckDB writes the values as text, so none becomes a Python float."""

from __future__ import annotations

import re
from collections.abc import Generator, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_models import VersionId

from tz_ps_conductor.series_patch import open_limited_connection
from tz_ps_conductor.series_read import (
    STAGED_SERIES_TABLE,
    NetworkSeriesRead,
    create_staged_series_table,
)

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

ROW_BLOCK = 512
"""Timesteps to a query, and to a chunk of the file. DuckDB holds a block's cells while it
joins them into rows, and each query reads the staged parquet once."""

_THREADS = 2
"""Each thread DuckDB joins a block's cells on holds memory of its own, outside the memory
limit. On 17 million values read from a local file, two threads held about 0.6 GB and
took 4.7 s, four 1.0 GB and 3.2 s, and fourteen 1.7 GB and 2.6 s."""

_TIME_HEADER = "timestep"

_NEWLINE = "\r\n"

_FORMULA_START = re.compile(r"'*[=+\-@\t\r\n]")
"""As ``FORMULA_START`` in ``frontend/src/lib/formula-guard.ts``."""

_QUOTED_CHARACTERS = ("\r", "\n", '"', "\ufeff", ",")
"""What makes papaparse's ``unparse`` quote a cell, beside a space at either end."""

_COLUMNS_TABLE = "csv_columns"

_EVERY_STAGED_ROW = "true"

# A read by label stages each name a member can have beside the attribute's own, so the
# staged parquet can hold a series the read does not answer.
_ANSWERED_ROWS_ONLY = f"""EXISTS (
    SELECT 1 FROM {STAGED_SERIES_TABLE} AS held
    WHERE held.component_type = series.component_type
      AND held.component_name = series.component_name
      AND held.stored_attribute = series.attribute
)"""

# JavaScript's `String(number)`, which `writeWideCsv` applies to each value, from DuckDB's
# text of the number. Both write the shortest digits that read back as the same number,
# but DuckDB writes `1.0` where JavaScript writes `1`, and switches to an exponent at other
# bounds. Text with no exponent needs only its `.0` dropped; text with one is taken apart
# into its digits and the position of its decimal point, and put back together by
# ECMA-262's Number::toString. Each macro takes the text, never the number: DuckDB expands
# a macro wherever it is named, so a cast inside one would run once for each use.
_JS_NUMBER_MACROS = """
CREATE MACRO js_mantissa(text) AS split_part(text, 'e', 1);
CREATE MACRO js_raw_digits(text) AS
    split_part(js_mantissa(text), '.', 1) || split_part(js_mantissa(text), '.', 2);
CREATE MACRO js_digits(text) AS rtrim(ltrim(js_raw_digits(text), '0'), '0');
CREATE MACRO js_point(text) AS
    length(split_part(js_mantissa(text), '.', 1)) + CAST(split_part(text, 'e', 2) AS INTEGER)
    - (length(js_raw_digits(text)) - length(ltrim(js_raw_digits(text), '0')));
CREATE MACRO js_layout(digits, point) AS
    CASE
        WHEN length(digits) <= point AND point <= 21
            THEN digits || repeat('0', point - length(digits))
        WHEN 0 < point AND point <= 21
            THEN substr(digits, 1, point) || '.' || substr(digits, point + 1)
        WHEN -6 < point AND point <= 0
            THEN '0.' || repeat('0', -point) || digits
        ELSE
            CASE WHEN length(digits) = 1 THEN digits
                 ELSE substr(digits, 1, 1) || '.' || substr(digits, 2) END
            || 'e' || CASE WHEN point - 1 < 0 THEN '-' ELSE '+' END
            || CAST(abs(point - 1) AS VARCHAR)
    END;
CREATE MACRO js_unsigned_exponent_text(text) AS js_layout(js_digits(text), js_point(text));
CREATE MACRO js_number_text(text) AS
    CASE
        WHEN text IN ('nan', '-nan') THEN 'NaN'
        WHEN text = 'inf' THEN 'Infinity'
        WHEN text = '-inf' THEN '-Infinity'
        WHEN text = '0.0' OR text = '-0.0' THEN '0'
        WHEN NOT contains(text, 'e') THEN
            CASE WHEN suffix(text, '.0') THEN left(text, -2) ELSE text END
        WHEN starts_with(text, '-') THEN '-' || js_unsigned_exponent_text(substr(text, 2))
        ELSE js_unsigned_exponent_text(text)
    END;
"""


def build_text_cell(text: str) -> str:
    """A text cell as ``writeWideCsv`` writes it: formula-guarded, then quoted as
    papaparse quotes it."""
    guarded = f"'{text}" if _FORMULA_START.match(text) else text
    if (
        any(character in guarded for character in _QUOTED_CHARACTERS)
        or guarded.startswith(" ")
        or guarded.endswith(" ")
    ):
        return '"' + guarded.replace('"', '""') + '"'
    return guarded


def build_series_header(component_name: str, unit: str | None) -> str:
    return component_name if unit is None else f"{component_name} [{unit}]"


@dataclass(frozen=True)
class WideSeriesCsv:
    """The staged parquet lives until ``iterate_csv`` finishes or ``discard`` runs, and
    the caller makes sure one of them does."""

    read: NetworkSeriesRead
    component_names: tuple[str, ...]
    unit: str | None
    keeps_empty_columns: bool
    """True gives a name that holds no series an empty column, so the file is a template
    to fill in; False gives it no column."""

    @property
    def version_id(self) -> VersionId:
        return self.read.version_id

    def iterate_csv(self) -> Generator[bytes]:
        """The whole file, one block of rows to a chunk. The first query runs before the
        first chunk is yielded, so taking that chunk is what surfaces a failing query."""
        try:
            with open_limited_connection(self.read.staging.limits) as connection:
                columns = _create_columns(
                    connection, self.read, self.component_names, self.keeps_empty_columns
                )
                yield _build_header(columns, self.unit).encode("utf-8")
                timesteps = self.read.timesteps
                kept = _build_kept_rows(self.read)
                for start in range(0, len(timesteps), ROW_BLOCK):
                    labels = timesteps[start : start + ROW_BLOCK]
                    cells = _read_block_cells(connection, columns, start, len(labels), kept)
                    yield "".join(
                        _NEWLINE + build_text_cell(label) + row_cells
                        for label, row_cells in zip(labels, cells, strict=True)
                    ).encode("utf-8")
        finally:
            self.discard()

    def discard(self) -> None:
        self.read.discard()


def _build_kept_rows(read: NetworkSeriesRead) -> str:
    return _EVERY_STAGED_ROW if read.stored_attributes is None else _ANSWERED_ROWS_ONLY


def _build_header(columns: Sequence[str], unit: str | None) -> str:
    return ",".join(
        build_text_cell(text)
        for text in (_TIME_HEADER, *(build_series_header(name, unit) for name in columns))
    )


def _create_columns(
    connection: DuckDBPyConnection,
    read: NetworkSeriesRead,
    component_names: Sequence[str],
    keeps_empty_columns: bool,
) -> tuple[str, ...]:
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    connection.execute(f"SET threads = {_THREADS}")
    # Each block reads the staged parquet again, and DuckDB's cache of it would hold the
    # whole file outside the memory limit: about 280 MB on 17 million values.
    connection.execute("SET enable_external_file_cache = false")
    connection.register_filesystem(StoredObjectFileSystem(series=read.staging.staged_parquet))
    connection.execute(_JS_NUMBER_MACROS)
    if read.stored_attributes is not None:
        create_staged_series_table(connection, read)
    names = tuple(dict.fromkeys(component_names))
    # Read even when every name keeps its column, so an unreadable staged series fails
    # before the first chunk, while the route can still answer its problem.
    held = {
        row[0]
        for row in connection.execute(
            f"SELECT DISTINCT component_name FROM read_parquet('{SERIES_URL}') AS series "
            f"WHERE {_build_kept_rows(read)}"
        ).fetchall()
    }
    columns = names if keeps_empty_columns else tuple(name for name in names if name in held)
    connection.execute(f"CREATE TABLE {_COLUMNS_TABLE} (position INTEGER, component_name VARCHAR)")
    if columns:
        connection.executemany(
            f"INSERT INTO {_COLUMNS_TABLE} VALUES (?, ?)", list(enumerate(columns))
        )
    return columns


def _read_block_cells(
    connection: DuckDBPyConnection, columns: Sequence[str], start: int, count: int, kept: str
) -> list[str]:
    """Each row's value cells, each after a comma. A timestep a series holds no value
    for is an empty cell."""
    if not columns:
        return [""] * count
    rows = connection.execute(_build_block_query(kept), [start, start + count]).fetchall()
    return [str(row[0]) for row in rows]


def _build_block_query(kept: str) -> str:
    """Each block reads the whole staged parquet, whose rows are in no order of time, so
    no row group can be skipped; the read is cheap beside the text it makes."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    WITH steps AS (SELECT range AS timestep_index FROM range($1, $2)),
    block AS (
        SELECT component_name, timestep_index,
               js_number_text(CAST(value AS VARCHAR)) AS cell
        FROM read_parquet('{SERIES_URL}') AS series
        WHERE timestep_index >= $1 AND timestep_index < $2 AND {kept}
    )
    SELECT string_agg(',' || coalesce(block.cell, ''), '' ORDER BY columns.position)
    FROM steps
    CROSS JOIN {_COLUMNS_TABLE} AS columns
    LEFT JOIN block
        ON block.component_name = columns.component_name
        AND block.timestep_index = steps.timestep_index
    GROUP BY steps.timestep_index
    ORDER BY steps.timestep_index
    """
