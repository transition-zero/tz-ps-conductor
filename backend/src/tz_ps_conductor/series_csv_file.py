from __future__ import annotations

import csv
import io
import re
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

_QUOTE_OR_LINE_END = re.compile('["\r\n]')

_QUOTE_RUN = re.compile('"+')

_LINE_ENDS = "\r\n"

_COPY = "series.csv"

_COPY_CHUNK_BYTES = 1024 * 1024

_DUCKDB_MAX_LINE_SIZE = 2_000_000
"""DuckDB's own ``max_line_size``, kept as the floor."""

_NUMBER = r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?"
"""As ``NUMBER`` in ``frontend/src/lib/csv.ts``, which ``readValue`` reads a cell by."""

_DECIMAL_COMMA = r"[+-]?(\d+(,\d*)?|,\d+)([eE][+-]?\d+)?"

_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
"""As ``GUARDED`` in ``frontend/src/lib/formula-guard.ts``."""

_UNIT_START = " ["

_UI_WHITESPACE = "".join(
    chr(code_point)
    for code_point in (
        *range(0x09, 0x0E),
        0x20,
        0xA0,
        0x1680,
        *range(0x2000, 0x200B),
        0x2028,
        0x2029,
        0x202F,
        0x205F,
        0x3000,
        0xFEFF,
    )
)
"""What JavaScript's ``String.prototype.trim`` removes, which the UI reads a cell after."""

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
            copy = Path(folder) / _COPY
            longest_record = _copy_file(self.path, copy)
            with _open_text(self.path, copy) as stream:
                records = _read_sample_records(stream)
            delimiter = _find_delimiter(records)
            headers = _parse_headers(self.path, records, delimiter)
            file = _CsvFile(
                self.path, copy, delimiter, len(headers), longest_record, "" in self.timesteps
            )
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
    longest_record: int
    """In bytes. DuckDB refuses a row as long as its ``max_line_size`` or longer, and holds
    a buffer of sixteen times that for each thread."""

    has_empty_label: bool
    """Whether the axis holds ``""``, which a row with a blank label and a value is then."""

    @property
    def has_decimal_comma(self) -> bool:
        return self.delimiter == ";"

    def build_read(self, columns: Sequence[_Column]) -> str:
        """The label, then ``columns``, every cell as text. The header row is skipped by
        position: its names are ``_parse_headers``' to read, keeping their case. Given an
        axis that holds ``""``, a blank label is ``""`` on a row that holds a value in
        ``columns``, and NULL on any other.

        DuckDB parses every column of a row whatever the statement reads, so each read
        holds a block of whole rows for each thread."""
        types = ", ".join(f"'c{position}': 'VARCHAR'" for position in range(self.width))
        read = (
            f"read_csv({_encode_literal(self.copy.as_posix())}, header = true, "
            f"columns = {{{types}}}, delim = {_encode_literal(self.delimiter)}, "
            "quote = '\"', escape = '\"', "
            "auto_detect = false, strict_mode = true, null_padding = false, "
            f"max_line_size = {max(_DUCKDB_MAX_LINE_SIZE, self.longest_record + 1)}, "
            "new_line = '\\n')"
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


@dataclass
class _QuoteScan:
    """Where a record ends, read a piece of text at a time. A quote opens a field only at
    the start of a record or straight after a delimiter the file may use. Inside one, a
    doubled quote is a quote, and a quote before a delimiter, a line end or the end of the
    text closes it; any other quote is text. A run of quotes is read whole, and one left
    unpaired at the end of a piece waits for the next."""

    quoted: bool = False
    previous: str = "\n"
    has_pending_quote: bool = False

    def iterate_record_ends(self, text: str) -> Iterator[tuple[int, int]]:
        """The start and end of each line end outside quotes, ``\r\n`` as one when the
        piece holds both."""
        position = self._read_pending_quote(text)
        while (found := _QUOTE_OR_LINE_END.search(text, position)) is not None:
            index = found.start()
            if text[index] == '"':
                position = self._read_quote(text, index)
            elif self.quoted:
                position = index + 1
            else:
                position = index + 2 if text.startswith("\r\n", index) else index + 1
                yield index, position
        if text:
            self.previous = text[-1]

    def _read_pending_quote(self, text: str) -> int:
        if not (self.has_pending_quote and text):
            return 0
        self.has_pending_quote = False
        if text[0] == '"':
            return 1
        self._read_closing_quote(text[0])
        return 0

    def _read_quote(self, text: str, index: int) -> int:
        if not self.quoted:
            before = text[index - 1] if index else self.previous
            self.quoted = before in _LINE_ENDS or before in _PREFERRED_DELIMITERS
            return index + 1
        run = _QUOTE_RUN.match(text, index)
        end = run.end() if run else index + 1
        if (end - index) % 2:
            if end == len(text):
                self.has_pending_quote = True
            else:
                self._read_closing_quote(text[end])
        return end

    def _read_closing_quote(self, after: str) -> None:
        if after in _LINE_ENDS or after in _PREFERRED_DELIMITERS:
            self.quoted = False


def _copy_file(path: Path, copy: Path) -> int:
    """Writes each record's end as ``\n``, which DuckDB is told to read, because it cannot
    read a quoted carriage return in a file whose records end ``\r\n``. Answers the length
    of the longest record in bytes. Read as Latin-1, each byte is one character, and no
    byte of a UTF-8 character is a quote, a delimiter or a line end."""
    scan = _QuoteScan()
    longest = 0
    length = 0
    ended_on_carriage_return = False
    try:
        with path.open("rb") as source, copy.open("wb") as target:
            while chunk := source.read(_COPY_CHUNK_BYTES):
                text = chunk.decode("latin-1")
                if ended_on_carriage_return and text.startswith("\n"):
                    text = text[1:]
                start = 0
                for index, end in scan.iterate_record_ends(text):
                    target.write(text[start:index].encode("latin-1") + b"\n")
                    longest = max(longest, length + index - start)
                    length = 0
                    start = end
                ended_on_carriage_return = start == len(text) > 0 and text.endswith("\r")
                target.write(text[start:].encode("latin-1"))
                length += len(text) - start
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    return max(longest, length)


@contextmanager
def _open_text(path: Path, copy: Path) -> Iterator[IO[str]]:
    try:
        with copy.open(encoding="utf-8-sig", newline="\n") as stream:
            yield stream
    except UnicodeDecodeError as undecodable:
        raise UnreadableSeriesFileError(path, "it is not UTF-8 text") from undecodable
    except csv.Error as malformed:
        raise UnreadableSeriesFileError(path, f"it cannot be read as CSV: {malformed}") from None
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened


def _find_delimiter(records: Sequence[str]) -> str:
    """Sniffed from the first complete records: a delimiter fits when it splits each into
    the same number of cells, two or more. As ``set_timesteps`` reads a timestep file, a
    semicolon wins over a comma that also fits only when a cell reads as a number on it.
    Cells are split by ``_parse_fields``, so no delimiter's probe reads a long record as
    one cell."""
    filled = [record for record in records if record.strip()]
    fitting = [delimiter for delimiter in _PREFERRED_DELIMITERS if _is_even_on(filled, delimiter)]
    if "," in fitting and ";" in fitting and _holds_a_semicolon_number(filled):
        return ";"
    return fitting[0] if fitting else ","


def _read_sample_records(stream: IO[str]) -> list[str]:
    """The header record, then records that are not blank, until there are two and they
    hold ``_SNIFFED_CHARACTERS``. A record runs on while ``_QuoteScan`` finds it quoted,
    and is read a piece at a time into one buffer, never a string for each line: one that
    reaches ``_MOST_SNIFFED_CHARACTERS`` ends the sample unread, or refuses the file when it
    is the header."""
    records: list[str] = []
    filled = 0
    held = 0
    pieces = io.StringIO()
    record_length = 0
    scan = _QuoteScan()
    while piece := stream.readline(_MOST_SNIFFED_CHARACTERS - record_length):
        pieces.write(piece)
        record_length += len(piece)
        if record_length >= _MOST_SNIFFED_CHARACTERS:
            if not records:
                raise csv.Error(f"its header row runs past {_MOST_SNIFFED_CHARACTERS} characters")
            record_length = 0
            break
        for _ in scan.iterate_record_ends(piece):
            pass
        if scan.quoted:
            continue
        record = pieces.getvalue().removesuffix("\n")
        pieces, record_length = io.StringIO(), 0
        if records and not record.strip():
            continue
        records.append(record)
        filled += 1
        held += len(record)
        if filled >= 2 and held >= _SNIFFED_CHARACTERS:
            break
    if record_length:
        records.append(pieces.getvalue())
    return records


def _is_even_on(records: Sequence[str], delimiter: str) -> bool:
    widths = {_calculate_cell_count(record, delimiter) for record in records}
    return len(widths) == 1 and widths.pop() >= 2


def _calculate_cell_count(record: str, delimiter: str) -> int:
    return len(_parse_fields(record, delimiter))


def _parse_fields(record: str, delimiter: str) -> list[str]:
    """``record``'s fields on ``delimiter``, their quotes taken off, as ``_QuoteScan`` reads
    them: a quote opens a field only as its first character."""
    pattern = re.compile(f'["{re.escape(delimiter)}]')
    fields: list[str] = []
    pieces: list[str] = []
    quoted = False
    field_start = 0
    position = 0
    while (found := pattern.search(record, position)) is not None:
        index = found.start()
        pieces.append(record[position:index])
        position = index + 1
        if record[index] == delimiter:
            if quoted:
                pieces.append(delimiter)
            else:
                fields.append("".join(pieces))
                pieces = []
                field_start = position
        elif not quoted and index == field_start:
            quoted = True
        elif quoted and record[position : position + 1] == '"':
            pieces.append('"')
            position += 1
        elif quoted and record[position : position + 1] in ("", delimiter, "\r", "\n"):
            quoted = False
        else:
            pieces.append('"')
    pieces.append(record[position:])
    fields.append("".join(pieces))
    return fields


def _holds_a_semicolon_number(records: Sequence[str]) -> bool:
    return any(
        re.fullmatch(_NUMBER, cell.strip()) or re.fullmatch(_DECIMAL_COMMA, cell.strip())
        for record in records
        for cell in _parse_fields(record, ";")
    )


def _parse_headers(path: Path, records: Sequence[str], delimiter: str) -> list[str]:
    if not records or not records[0]:
        raise UnreadableSeriesFileError(path, "it holds no header row")
    try:
        return next(
            csv.reader(io.StringIO(records[0], newline=""), delimiter=delimiter, strict=True)
        )
    except csv.Error as malformed:
        raise UnreadableSeriesFileError(
            path, f"its header row cannot be read as CSV: {malformed}"
        ) from None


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
    except duckdb.OutOfMemoryException as exhausted:
        raise UnreadableSeriesFileError(
            path, "it cannot be read within the memory limit: " + _build_csv_reason(exhausted)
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
        _build_blank(f"trim({column.sql_name}, {_encode_literal(_UI_WHITESPACE)})")
        for column in columns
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
    """Every label, a blank one as NULL. A row with a blank label may only be blank, which
    each batch checks for its own columns, unless the axis holds ``""``."""
    with _locate_unreadable_file(file.path):
        connection.execute(
            f"CREATE OR REPLACE TABLE {_LABELS} AS "
            f"SELECT CASE WHEN NOT {_build_blank('label')} THEN label END AS label "
            f"FROM {file.build_read(())}"
        )


def _validate_labels(
    connection: DuckDBPyConnection, file: _CsvFile, columns: Sequence[_Column]
) -> None:
    """A label is the timestep it names exactly, once."""
    path = file.path
    if found := _find_one(
        connection,
        f"SELECT label FROM {_LABELS} ANTI JOIN {_AXIS} USING (label) "
        "WHERE label IS NOT NULL ORDER BY label",
    ):
        raise SeriesFileTimestepsMismatchError(
            path, f"{found[0]!r} is not a timestep of this network"
        )
    if found := _find_one(
        connection,
        f"SELECT label, count(*) FROM {_LABELS} WHERE label IS NOT NULL GROUP BY label "
        "HAVING count(*) > 1 ORDER BY label",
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
    when it does not, so this reads every column at once. A file whose only rows with a
    blank label are padding leaves each column's ``""`` cell blank, which a batch refuses
    for a column that holds values elsewhere."""
    count = 0
    if columns:
        with _locate_unreadable_file(file.path):
            found = connection.execute(
                f"SELECT count(*) FROM {file.build_read(columns)} WHERE label = ''"
            ).fetchone()
        count = int(str(found[0])) if found else 0
    if count == 0 and not _find_one(connection, f"SELECT 1 FROM {_LABELS} WHERE label IS NULL"):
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
                SELECT label, column_name, trim(cell, {_encode_literal(_UI_WHITESPACE)}) AS text
                FROM {file.build_read(columns)}
                UNPIVOT INCLUDE NULLS (cell FOR column_name IN ({names}))
            )
            SELECT columns.position, columns.header, columns.url_token, columns.attribute,
                   columns.component_name,
                   bool_or(NOT {_build_blank("cells.text")}) AS holds_values,
                   bool_or(axis.position IS NULL AND NOT {_build_blank("cells.text")})
                       AS holds_unlabelled_values,
                   list({number} ORDER BY axis.position) FILTER (axis.position IS NOT NULL)
                       AS numbers,
                   arg_min(axis.label, axis.position) FILTER ({number} IS NULL)
                       AS first_blank_label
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
        f"SELECT position, header, first_blank_label FROM {_BATCH} "
        "WHERE holds_values AND first_blank_label IS NOT NULL ORDER BY position",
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
