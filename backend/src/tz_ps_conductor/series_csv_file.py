from __future__ import annotations

import csv
import re
import shutil
from collections.abc import Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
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
limit.
"""

BYTES_PER_STAGED_COLUMN = 2 * 1024 * 1024
"""What one column costs that statement whatever its length, with headroom over what it
was measured at: DuckDB works on blocks of 2,048 rows, and gives each group of the ordered
aggregate its own. Measured on DuckDB 1.5.6 with 14 threads on a file of 24 rows, a batch
of 112 columns failed under 128 MiB (1.1 MiB a column) and one of 1,142 under 1 GiB.
"""

_SNIFFED_CHARACTERS = 4096

_MOST_SNIFFED_CHARACTERS = 16 * 1024 * 1024
"""Where the sniff stops reading one record, so a quote that is never closed does not read
the whole file into memory. DuckDB's read refuses such a file."""

_PREFERRED_DELIMITERS = ",\t|;"

_COPY = "series.csv"

_NUMBER = r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?"
"""As ``NUMBER`` in ``frontend/src/lib/csv.ts``, which ``readValue`` reads a cell by."""

_DECIMAL_COMMA = r"[+-]?(\d+,?\d*|,\d+)([eE][+-]?\d+)?"

_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
"""As ``GUARDED`` in ``frontend/src/lib/formula-guard.ts``."""

_UNIT_START = " ["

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
        """Every read is of one copy under ``table.scratch``, so the file cannot change
        between them, and DuckDB never reads the caller's name as a glob."""
        with TemporaryDirectory(dir=table.scratch) as folder:
            copy = _copy_file(self.path, Path(folder) / _COPY)
            delimiter = _read_delimiter(self.path, copy)
            headers = _read_headers(self.path, copy, delimiter)
            file = _CsvFile(self.path, copy, delimiter, len(headers), "" in self.timesteps)
            columns = _list_named_columns(self.path, headers, frozenset(self.component_names))
            try:
                self._write_columns(table, file, columns)
            finally:
                for name in _TABLES:
                    table.connection.execute(f"DROP TABLE IF EXISTS {name}")

    def _write_columns(
        self, table: SeriesChangeTable, file: _CsvFile, columns: Sequence[_Column]
    ) -> None:
        connection = table.connection
        _create_axis(connection, self.timesteps)
        _create_labels(connection, file)
        _validate_labels(connection, file, columns)
        if columns:
            _create_columns(connection, self, columns)
        column_bytes = len(self.timesteps) * BYTES_PER_STAGED_VALUE + BYTES_PER_STAGED_COLUMN
        batch_columns = max(1, table.limits.memory_limit_bytes // column_bytes)
        for start in range(0, len(columns), batch_columns):
            _write_batch(table, file, columns[start : start + batch_columns], len(self.timesteps))


@dataclass(frozen=True)
class _CsvFile:
    path: Path
    """The caller's file, which a refusal names."""

    copy: Path
    delimiter: str
    width: int
    has_empty_label: bool
    """Whether the axis holds ``""``, which a row with a blank label and a value is then."""

    @property
    def has_decimal_comma(self) -> bool:
        return self.delimiter == ";"

    def build_read(self, columns: Sequence[_Column]) -> str:
        """The label, then ``columns``, every cell as text. The header row is skipped by
        position: its names are ``_read_headers``' to read, keeping their case. Given an
        axis that holds ``""``, a blank label is ``""`` on a row that holds a value in
        ``columns``, and NULL on any other.

        DuckDB parses every column of a row whatever the statement reads, so each read
        holds a block of whole rows for each thread."""
        types = ", ".join(f"'c{position}': 'VARCHAR'" for position in range(self.width))
        read = (
            f"read_csv({_encode_literal(self.copy.as_posix())}, header = true, "
            f"columns = {{{types}}}, delim = {_encode_literal(self.delimiter)}, "
            "quote = '\"', escape = '\"', "
            "auto_detect = false, strict_mode = true, null_padding = false)"
        )
        kept = "".join(f", {column.sql_name}" for column in columns)
        return f"(SELECT {self._build_label(columns)} AS label{kept} FROM {read})"

    def _build_label(self, columns: Sequence[_Column]) -> str:
        if not (self.has_empty_label and columns):
            return _build_unguarded("c0")
        return (
            f"CASE WHEN NOT {_build_blank('c0')} THEN {_build_unguarded('c0')} "
            f"WHEN NOT ({_build_blank_row(columns)}) THEN '' END"
        )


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


def _copy_file(path: Path, copy: Path) -> Path:
    try:
        shutil.copyfile(path, copy)
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    return copy


@contextmanager
def _open_text(path: Path, copy: Path) -> Iterator[IO[str]]:
    try:
        with copy.open(encoding="utf-8-sig", newline="") as stream:
            yield stream
    except UnicodeDecodeError as undecodable:
        raise UnreadableSeriesFileError(path, "it is not UTF-8 text") from undecodable
    except csv.Error as malformed:
        raise UnreadableSeriesFileError(path, f"it cannot be read as CSV: {malformed}") from None
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened


def _read_delimiter(path: Path, copy: Path) -> str:
    """Sniffed from the first complete records: a delimiter fits when it splits each into
    the same number of cells, two or more. As ``set_timesteps`` reads a timestep file, a
    semicolon wins over a comma that also fits only when a cell reads as a number on it.
    Cells are counted outside quotes, so no delimiter's probe reads a long record as one
    cell."""
    with _open_text(path, copy) as stream:
        records = _read_sample_records(stream)
    fitting = [delimiter for delimiter in _PREFERRED_DELIMITERS if _is_even_on(records, delimiter)]
    if "," in fitting and ";" in fitting and _holds_a_semicolon_number(records):
        return ";"
    return fitting[0] if fitting else ","


def _read_sample_records(stream: IO[str]) -> list[str]:
    """Whole records that are not blank, the header's among them, until they hold
    ``_SNIFFED_CHARACTERS``. A record runs on while it holds an odd number of quotes."""
    records: list[str] = []
    held = 0
    record = ""
    for line in stream:
        record += line
        if record.count('"') % 2 and len(record) < _MOST_SNIFFED_CHARACTERS:
            continue
        if record.strip():
            records.append(record.rstrip("\r\n"))
            held += len(record)
        record = ""
        if held >= _SNIFFED_CHARACTERS:
            break
    return records


def _is_even_on(records: Sequence[str], delimiter: str) -> bool:
    widths = {_calculate_cell_count(record, delimiter) for record in records}
    return len(widths) == 1 and widths.pop() >= 2


def _calculate_cell_count(record: str, delimiter: str) -> int:
    """Every other piece between quotes lies outside them, a doubled quote included."""
    return 1 + sum(piece.count(delimiter) for piece in record.split('"')[::2])


def _holds_a_semicolon_number(records: Sequence[str]) -> bool:
    return any(
        re.fullmatch(_NUMBER, cell.strip()) or re.fullmatch(_DECIMAL_COMMA, cell.strip())
        for record in records
        for cell in record.split(";")
    )


def _read_headers(path: Path, copy: Path, delimiter: str) -> list[str]:
    with _open_text(path, copy) as stream:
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
    """The header whole, or else the header less a final `` [unit]``, as the UI's export
    writes one after the name."""
    if header in component_names:
        return header
    start = header.rfind(_UNIT_START)
    if start >= 0 and header.endswith("]") and header[:start] in component_names:
        return header[:start]
    return None


@contextmanager
def _locate_unreadable_file(path: Path) -> Iterator[None]:
    """Re-raises DuckDB's refusal of a read of the file's copy against the caller's file."""
    import duckdb

    try:
        yield
    except (duckdb.InvalidInputException, duckdb.ConversionException) as malformed:
        raise UnreadableSeriesFileError(
            path, "it cannot be read as CSV: " + _build_csv_reason(malformed)
        ) from None


def _build_csv_reason(error: Exception) -> str:
    """DuckDB's line number and its reason: the last line before the fixes it suggests,
    or before the indented options it read with, which name the file's path. The line it
    quotes comes first and may run over several lines, with a blank one among them."""
    lines = str(error).splitlines()
    where = lines[0].split("Error: ", 1)[-1] if lines else ""
    reason = ""
    for line in lines[1:]:
        if line.startswith(("Possible", "  ")):
            break
        reason = line.strip() or reason
    return f"{where}: {reason}" if reason else where


def _build_unguarded(column: str) -> str:
    return (
        f"CASE WHEN regexp_matches({column}, '^''+[=+\\-@\\t\\r\\n]') "
        f"THEN substr({column}, 2) ELSE {column} END"
    )


def _build_blank(text: str) -> str:
    return f"coalesce({text}, '') = ''"


def _build_blank_row(columns: Sequence[_Column]) -> str:
    return " AND ".join(
        _build_blank(f"trim({column.sql_name}, {_WHITESPACE})") for column in columns
    )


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
    batch checks for its own columns, unless the axis holds ``""``."""
    with _locate_unreadable_file(file.path):
        connection.execute(
            f"CREATE OR REPLACE TABLE {_LABELS} AS SELECT label FROM {file.build_read(())} "
            f"WHERE NOT {_build_blank('label')}"
        )


def _validate_labels(
    connection: DuckDBPyConnection, file: _CsvFile, columns: Sequence[_Column]
) -> None:
    """A label is the timestep it names exactly, once."""
    path = file.path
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
        f"SELECT label FROM {_AXIS} ANTI JOIN {_LABELS} USING (label) WHERE label <> '' "
        "ORDER BY position",
    ):
        raise SeriesFileTimestepsMismatchError(path, f"no row holds the timestep {found[0]!r}")
    if file.has_empty_label:
        _validate_empty_label(connection, file, columns)


def _validate_empty_label(
    connection: DuckDBPyConnection, file: _CsvFile, columns: Sequence[_Column]
) -> None:
    """A row with a blank label is the timestep ``""`` when it holds a value, and padding
    when it does not, so this reads every column at once."""
    count = 0
    if columns:
        with _locate_unreadable_file(file.path):
            found = connection.execute(
                f"SELECT count(*) FROM {file.build_read(columns)} WHERE label = ''"
            ).fetchone()
        count = int(str(found[0])) if found else 0
    if count == 0:
        raise SeriesFileTimestepsMismatchError(file.path, "no row holds the timestep ''")
    if count > 1:
        raise SeriesFileTimestepsMismatchError(file.path, f"'' is on {count} rows")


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


def _write_batch(
    table: SeriesChangeTable, file: _CsvFile, columns: Sequence[_Column], length: int
) -> None:
    """Each column of the batch as one series, read from the file again, so the ordered
    aggregate holds one batch of values. The labels are checked first, so a row the axis
    does not hold is a row with a blank label."""
    connection = table.connection
    names = ", ".join(column.sql_name for column in columns)
    number = _build_number("cells.text", decimal_comma=file.has_decimal_comma)
    with _locate_unreadable_file(file.path):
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
    _validate_batch(connection, file.path, length)
    table.write_rows(
        "SELECT url_token, attribute, component_name, numbers, CAST(NULL AS JSON[]) AS value "
        f"FROM {_BATCH} WHERE holds_values"
    )


def _validate_batch(connection: DuckDBPyConnection, path: Path, length: int) -> None:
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
    if found := _find_one(
        connection,
        f"SELECT position, header FROM {_BATCH} WHERE holds_values AND len(numbers) < {length} "
        "ORDER BY position",
    ):
        position, header = found
        column = _Column(int(str(position)), str(header), None)
        raise SeriesFileNotANumberError(
            path, f"the cell at timestep '' in {column.location} holds no number"
        )


def _build_number(text: str, *, decimal_comma: bool) -> str:
    """The number a cell's trimmed ``text`` stands for, as the UI's ``readValue`` reads it,
    or NULL. Not ``TRY_CAST``, which takes ``1_000`` and ``1e400``."""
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
