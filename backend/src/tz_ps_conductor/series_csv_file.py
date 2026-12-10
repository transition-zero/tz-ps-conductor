from __future__ import annotations

import csv
import re
from collections.abc import Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import IO, TYPE_CHECKING, override

from tz_ps_conductor.errors import (
    SeriesFileComponentNotFoundError,
    SeriesFileNotANumberError,
    SeriesFileRepeatedComponentError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_patch import SeriesChangeTable, SeriesSource

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

BYTES_PER_STAGED_VALUE = 512
"""What one value costs the statement that gathers a batch of columns into series, with
headroom over what it was measured at.

``list(... ORDER BY ...)`` holds every value of every group and does not spill, so the
columns are gathered a batch at a time. Measured on DuckDB 1.5.6 with 14 threads, the
smallest figure that finished was 256 under 128 MiB, on a file of 240 columns, and 160
under 1 GiB, on a file of 1,142 columns: the CSV reader's own blocks cost more of a small
limit. At 512, ten million values take no longer than at 256.
"""

BYTES_PER_STAGED_COLUMN = 2 * 1024 * 1024
"""What one column costs that statement whatever its length, with headroom over what it
was measured at: DuckDB works on blocks of 2,048 rows, and gives each group of the ordered
aggregate its own. Measured on DuckDB 1.5.6 with 14 threads on a file of 24 rows, a batch
of 112 columns failed under 128 MiB (1.1 MiB a column) and one of 1,142 under 1 GiB.
"""

_SNIFFED_CHARACTERS = 4096

_DELIMITERS = ",;\t|"

_NUMBER = r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?"
"""As ``NUMBER`` in ``frontend/src/lib/csv.ts``, which ``readValue`` reads a cell by."""

_DECIMAL_COMMA = r"[+-]?(\d+,?\d*|,\d+)([eE][+-]?\d+)?"

_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
"""As ``GUARDED`` in ``frontend/src/lib/formula-guard.ts``."""

_UNIT_SUFFIX = re.compile(r"^(.*?)\s*\[([^\]]*)\]$")
"""As ``UNIT_SUFFIX`` in ``frontend/src/features/series/csv.ts``."""

_WHITESPACE = "' ' || chr(9) || chr(10) || chr(13)"

_LABELS = "series_csv_labels"

_AXIS = "series_csv_axis"

_COLUMNS = "series_csv_columns"

_BATCH = "series_csv_batch"

_TABLES = (_LABELS, _AXIS, _COLUMNS, _BATCH)


@dataclass(frozen=True)
class SeriesCsvFile(SeriesSource):
    """A wide CSV: a column of timestep labels, then a column for each component, as the
    UI writes it.

    ``timesteps`` is the network's time axis, and ``component_names`` the names of its
    components of the type ``url_token`` addresses, as the caller read them. A label
    matches a timestep exactly, in any row order, and a header matches a name exactly,
    keeping its case. A column that is blank from top to bottom writes nothing.
    """

    path: Path
    url_token: str
    attribute: str
    timesteps: Sequence[str]
    component_names: Collection[str]

    @override
    def write_into(self, table: SeriesChangeTable) -> None:
        delimiter = _read_delimiter(self.path)
        headers = _read_headers(self.path, delimiter)
        file = _CsvFile(self.path, delimiter, len(headers))
        columns = _list_named_columns(self.path, headers, frozenset(self.component_names))
        connection = table.connection
        try:
            _create_axis(connection, self.timesteps)
            _create_labels(connection, file)
            _validate_labels(connection, self.path)
            if columns:
                _create_columns(connection, self, columns)
            column_bytes = len(self.timesteps) * BYTES_PER_STAGED_VALUE + BYTES_PER_STAGED_COLUMN
            batch_columns = max(1, table.limits.memory_limit_bytes // column_bytes)
            for start in range(0, len(columns), batch_columns):
                _write_batch(table, file, columns[start : start + batch_columns])
        finally:
            for name in _TABLES:
                connection.execute(f"DROP TABLE IF EXISTS {name}")


@dataclass(frozen=True)
class _CsvFile:
    path: Path
    delimiter: str
    width: int

    @property
    def has_decimal_comma(self) -> bool:
        return self.delimiter == ";"

    def build_read(self, columns: Sequence[_Column]) -> str:
        """The label, then ``columns``, every cell as text. The header row is skipped by
        position: its names are ``_read_headers``' to read, keeping their case.

        DuckDB parses every column of a row whatever the statement reads, so each read
        holds a block of whole rows for each thread."""
        types = ", ".join(f"'c{position}': 'VARCHAR'" for position in range(self.width))
        read = (
            f"read_csv({_encode_literal(self.path.as_posix())}, header = true, "
            f"columns = {{{types}}}, delim = {_encode_literal(self.delimiter)}, "
            "quote = '\"', escape = '\"', "
            "auto_detect = false, strict_mode = true, null_padding = false)"
        )
        kept = "".join(f", {column.sql_name}" for column in columns)
        return f"(SELECT {_build_unguarded('c0')} AS label{kept} FROM {read})"


@dataclass(frozen=True)
class _Column:
    position: int
    header: str
    component_name: str | None
    """None for a column with no header, which may only be blank."""

    @property
    def sql_name(self) -> str:
        return f"c{self.position}"

    @property
    def location(self) -> str:
        return f"column {self.position + 1} ({self.header!r})"


@contextmanager
def _open_text(path: Path) -> Iterator[IO[str]]:
    try:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            yield stream
    except UnicodeDecodeError as undecodable:
        raise UnreadableSeriesFileError(path, "it is not UTF-8 text") from undecodable
    except csv.Error as malformed:
        raise UnreadableSeriesFileError(path, f"it cannot be read as CSV: {malformed}") from None
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened


def _read_delimiter(path: Path) -> str:
    """Sniffed as ``set_timesteps`` sniffs a timestep file: a semicolon splits the file
    only when every row splits evenly on it and a cell reads as a number there."""
    with _open_text(path) as stream:
        sample = _read_sample(stream)
    try:
        guess = csv.Sniffer().sniff(sample, delimiters=_DELIMITERS).delimiter
    except csv.Error:
        guess = ","
    if guess == "," and _is_even_on_semicolon(path):
        return ";"
    return guess


def _read_sample(stream: IO[str]) -> str:
    lines: list[str] = []
    held = 0
    for line in stream:
        if line.strip():
            lines.append(line.rstrip("\r\n"))
            held += len(line)
        if held >= _SNIFFED_CHARACTERS:
            break
    return "\n".join(lines)[:_SNIFFED_CHARACTERS]


def _is_even_on_semicolon(path: Path) -> bool:
    """Read a row at a time, and stopped at the first row that does not split evenly."""
    width = 0
    holds_a_number = False
    with _open_text(path) as stream:
        for cells in csv.reader(stream, delimiter=";"):
            if not any(cell.strip() for cell in cells):
                continue
            if width == 0:
                width = len(cells)
            if width < 2 or len(cells) != width:
                return False
            holds_a_number = holds_a_number or any(_is_semicolon_number(cell) for cell in cells)
    return holds_a_number


def _is_semicolon_number(cell: str) -> bool:
    text = cell.strip()
    return re.fullmatch(_NUMBER, text) is not None or re.fullmatch(_DECIMAL_COMMA, text) is not None


def _read_headers(path: Path, delimiter: str) -> list[str]:
    with _open_text(path) as stream:
        headers = next(csv.reader(stream, delimiter=delimiter), [])
    if not headers:
        raise UnreadableSeriesFileError(path, "it holds no header row")
    return headers


def _list_named_columns(
    path: Path, headers: Sequence[str], component_names: frozenset[str]
) -> list[_Column]:
    """Every column after the labels, each named by its position in the file, never by its
    header: DuckDB matches a column name without regard to case."""
    columns: list[_Column] = []
    first_position_of: dict[str, int] = {}
    for position, header in enumerate(headers[1:], start=1):
        text = _normalise_guarded(header)
        if not text.strip():
            columns.append(_Column(position, text, None))
            continue
        component_name = _find_component_name(text, component_names)
        column = _Column(position, text, component_name)
        if component_name is None:
            raise SeriesFileComponentNotFoundError(path, f"{column.location} names no component")
        if (first := first_position_of.get(component_name)) is not None:
            raise SeriesFileRepeatedComponentError(
                path, f"columns {first + 1} and {position + 1} both name {component_name!r}"
            )
        first_position_of[component_name] = position
        columns.append(column)
    return columns


def _normalise_guarded(text: str) -> str:
    return text[1:] if _GUARDED.match(text) else text


def _find_component_name(header: str, component_names: frozenset[str]) -> str | None:
    if header in component_names:
        return header
    found = _UNIT_SUFFIX.match(header)
    if found is not None and found[1] in component_names:
        return found[1]
    return None


def _build_csv_reason(error: Exception) -> str:
    """DuckDB's line number and the reason under it, without the fixes it suggests, the
    file's path or the options it read with."""
    lines = [line.strip() for line in str(error).splitlines()]
    where = lines[0].split("Error: ", 1)[-1] if lines else ""
    fixes = lines.index("Possible fixes:") if "Possible fixes:" in lines else len(lines)
    reason = next((line for line in reversed(lines[1:fixes]) if line), "")
    return f"{where}: {reason}" if reason else where


def _build_unguarded(column: str) -> str:
    return (
        f"CASE WHEN regexp_matches({column}, '^''+[=+\\-@\\t\\r\\n]') "
        f"THEN substr({column}, 2) ELSE {column} END"
    )


def _build_blank(text: str) -> str:
    return f"coalesce({text}, '') = ''"


def _encode_literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def _create_axis(connection: DuckDBPyConnection, timesteps: Sequence[str]) -> None:
    connection.execute(
        f"CREATE OR REPLACE TABLE {_AXIS} AS SELECT unnest($1) AS label, "
        "generate_subscripts($1, 1) - 1 AS position",
        [list(timesteps)],
    )


def _create_labels(connection: DuckDBPyConnection, file: _CsvFile) -> None:
    """Every label but a blank one. A row with a blank label may only be blank, which each
    batch checks for its own columns."""
    import duckdb

    try:
        connection.execute(
            f"CREATE OR REPLACE TABLE {_LABELS} AS SELECT label FROM {file.build_read(())} "
            f"WHERE NOT {_build_blank('label')}"
        )
    except (duckdb.InvalidInputException, duckdb.ConversionException) as malformed:
        raise UnreadableSeriesFileError(
            file.path, "it cannot be read as CSV: " + _build_csv_reason(malformed)
        ) from None


def _validate_labels(connection: DuckDBPyConnection, path: Path) -> None:
    """A label is the timestep it names exactly, once."""
    if found := _find_one(
        connection,
        f"SELECT label FROM {_LABELS} ANTI JOIN {_AXIS} USING (label) ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(
            path, f"{found[0]!r} is not a timestep of this network"
        )
    if found := _find_one(
        connection,
        f"SELECT label, count(*) FROM {_LABELS} GROUP BY label HAVING count(*) > 1 ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"{found[0]!r} is on {found[1]} rows")
    if found := _find_one(
        connection,
        f"SELECT label FROM {_AXIS} ANTI JOIN {_LABELS} USING (label) ORDER BY position",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"no row holds the timestep {found[0]!r}")


def _find_one(connection: DuckDBPyConnection, query: str) -> tuple[object, ...] | None:
    return connection.execute(f"{query} LIMIT 1").fetchone()


def _create_columns(
    connection: DuckDBPyConnection, source: SeriesCsvFile, columns: Sequence[_Column]
) -> None:
    connection.execute(
        f"CREATE OR REPLACE TABLE {_COLUMNS} (column_name VARCHAR, position INTEGER, "
        "header VARCHAR, url_token VARCHAR, attribute VARCHAR, component_name VARCHAR)"
    )
    connection.executemany(
        f"INSERT INTO {_COLUMNS} VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                column.sql_name,
                column.position,
                column.header,
                source.url_token,
                source.attribute,
                column.component_name,
            )
            for column in columns
        ],
    )


def _write_batch(table: SeriesChangeTable, file: _CsvFile, columns: Sequence[_Column]) -> None:
    """Each column of the batch as one series, read from the file again, so the ordered
    aggregate holds one batch of values. The labels are checked first, so a row the axis
    does not hold is a row with a blank label."""
    connection = table.connection
    names = ", ".join(column.sql_name for column in columns)
    number = _build_number("cells.text", decimal_comma=file.has_decimal_comma)
    connection.execute(
        f"""
        CREATE OR REPLACE TABLE {_BATCH} AS
        WITH cells AS (
            SELECT label, column_name, trim(cell, {_WHITESPACE}) AS text
            FROM {file.build_read(columns)}
            UNPIVOT INCLUDE NULLS (cell FOR column_name IN ({names}))
        )
        SELECT columns.position, columns.header, columns.url_token, columns.attribute,
               columns.component_name,
               bool_or(NOT {_build_blank("cells.text")}) AS holds_values,
               bool_or(axis.position IS NULL AND NOT {_build_blank("cells.text")})
                   AS holds_unlabelled_values,
               list({number} ORDER BY axis.position) FILTER (axis.position IS NOT NULL)
                   AS numbers
        FROM cells
        JOIN {_COLUMNS} AS columns USING (column_name)
        LEFT JOIN {_AXIS} AS axis USING (label)
        GROUP BY ALL
        """
    )
    _validate_batch(connection, file.path)
    table.write_rows(
        "SELECT url_token, attribute, component_name, numbers, CAST(NULL AS JSON[]) AS value "
        f"FROM {_BATCH} WHERE holds_values"
    )


def _validate_batch(connection: DuckDBPyConnection, path: Path) -> None:
    if _find_one(connection, f"SELECT 1 FROM {_BATCH} WHERE holds_unlabelled_values"):
        raise SeriesFileTimestepsMismatchError(path, "a row holds values but no timestep label")
    if found := _find_one(
        connection,
        f"SELECT position FROM {_BATCH} WHERE holds_values AND component_name IS NULL "
        "ORDER BY position",
    ):
        raise SeriesFileComponentNotFoundError(
            path, f"column {int(str(found[0])) + 1} holds values but no header"
        )
    if found := _find_one(
        connection,
        f"SELECT batch.position, batch.header, axis.label FROM {_BATCH} AS batch "
        f"JOIN {_AXIS} AS axis ON axis.position = list_position(batch.numbers, NULL) - 1 "
        "WHERE batch.holds_values ORDER BY batch.position",
    ):
        position, header, label = found
        column = _Column(int(str(position)), str(header), None)
        raise SeriesFileNotANumberError(
            path, f"the cell at timestep {label!r} in {column.location} holds no number"
        )


def _build_number(text: str, *, decimal_comma: bool) -> str:
    """The number a cell's trimmed ``text`` stands for, as the UI's ``readValue`` reads it,
    or NULL. Not ``TRY_CAST``, which takes ``true`` and ``1e400``."""
    comma_branch = (
        f"WHEN regexp_full_match({text}, '{_DECIMAL_COMMA}') "
        f"THEN {_build_finite(f"CAST(replace({text}, ',', '.') AS DOUBLE)")} "
        if decimal_comma
        else ""
    )
    return (
        "CASE "
        f"WHEN regexp_full_match({text}, '{_NUMBER}') "
        f"THEN {_build_finite(f'CAST({text} AS DOUBLE)')} "
        f"{comma_branch}"
        f"WHEN lower({text}) = 'nan' THEN CAST('nan' AS DOUBLE) "
        rf"WHEN regexp_full_match(lower({text}), '\+?inf(inity)?') THEN CAST('inf' AS DOUBLE) "
        f"WHEN regexp_full_match(lower({text}), '-inf(inity)?') THEN CAST('-inf' AS DOUBLE) "
        "END"
    )


def _build_finite(number: str) -> str:
    """A number past a double's range is refused rather than read as an infinity nobody
    wrote."""
    return f"CASE WHEN isfinite({number}) THEN {number} END"
