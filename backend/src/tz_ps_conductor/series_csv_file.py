from __future__ import annotations

import csv
import io
from collections.abc import Collection, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import IO, override

from tz_ps_conductor.csv_reading import (
    DECIMAL_COMMA,
    NUMBER,
    find_delimiter,
    normalise_guarded,
    read_sample_records,
)
from tz_ps_conductor.errors import UnreadableSeriesFileError
from tz_ps_conductor.series_file_columns import (
    Column,
    build_blank,
    encode_literal,
    list_named_columns,
    locate_unreadable_file,
    write_columns,
)
from tz_ps_conductor.series_patch import SeriesChangeTable, SeriesSource

_COPY = "series.csv"

_COPY_CHUNK_BYTES = 1024 * 1024

_DUCKDB_MAX_LINE_SIZE = 2_000_000
"""DuckDB's own ``max_line_size``, kept as the floor."""

_WHITESPACE = "' ' || chr(9) || chr(10) || chr(13)"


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
                records = read_sample_records(stream)
            delimiter = find_delimiter(records)
            headers = _parse_headers(self.path, records, delimiter)
            file = _CsvFile(
                self.path, copy, delimiter, len(headers), longest_record, "" in self.timesteps
            )
            columns = list_named_columns(
                self.path,
                [normalise_guarded(header) for header in headers],
                frozenset(self.component_names),
            )
            write_columns(table, self, file, columns)


@dataclass(frozen=True)
class _CsvFile:
    path: Path
    """The caller's file, which a refusal names."""

    copy: Path
    delimiter: str
    width: int
    longest_record: int
    """In bytes. DuckDB refuses a row longer than its ``max_line_size``, and holds a buffer
    of sixteen times that for each thread."""

    has_empty_label: bool
    """Whether the axis holds ``""``, which a row with a blank label and a value is then."""

    @property
    def has_decimal_comma(self) -> bool:
        return self.delimiter == ";"

    def build_cell(self, cell: str) -> str:
        return f"nullif(trim({cell}, {_WHITESPACE}), '')"

    def build_number(self, text: str) -> str:
        return _build_number(text, decimal_comma=self.has_decimal_comma)

    def locate_unreadable(self) -> AbstractContextManager[None]:
        return locate_unreadable_file(self.path, self.copy, "CSV")

    def build_read(self, columns: Sequence[Column]) -> str:
        """The label, then ``columns``, every cell as text. The header row is skipped by
        position: its names are ``_parse_headers``' to read, keeping their case. Given an
        axis that holds ``""``, a blank label is ``""`` on a row that holds a value in
        ``columns``, and NULL on any other.

        DuckDB parses every column of a row whatever the statement reads, so each read
        holds a block of whole rows for each thread."""
        types = ", ".join(f"'c{position}': 'VARCHAR'" for position in range(self.width))
        read = (
            f"read_csv({encode_literal(self.copy.as_posix())}, header = true, "
            f"columns = {{{types}}}, delim = {encode_literal(self.delimiter)}, "
            "quote = '\"', escape = '\"', "
            "auto_detect = false, strict_mode = true, null_padding = false, "
            f"max_line_size = {max(_DUCKDB_MAX_LINE_SIZE, self.longest_record)})"
        )
        kept = "".join(f", {column.sql_name}" for column in columns)
        return f"(SELECT {self._build_label(columns)} AS label{kept} FROM {read})"

    def _build_label(self, columns: Sequence[Column]) -> str:
        if not (self.has_empty_label and columns):
            return _build_unguarded("c0")
        return (
            f"CASE WHEN NOT {build_blank('c0')} THEN {_build_unguarded('c0')} "
            f"WHEN NOT ({_build_blank_row(columns)}) THEN '' END"
        )


def _copy_file(path: Path, copy: Path) -> int:
    """Answers the length of the longest record in bytes, a record running on past a
    newline while it holds an odd number of quotes."""
    longest = 0
    length = 0
    quoted = False
    try:
        with path.open("rb") as source, copy.open("wb") as target:
            while chunk := source.read(_COPY_CHUNK_BYTES):
                target.write(chunk)
                start = 0
                while (end := chunk.find(b"\n", start)) >= 0:
                    length += end - start
                    quoted ^= chunk.count(b'"', start, end) % 2 == 1
                    if not quoted:
                        longest = max(longest, length)
                        length = 0
                    start = end + 1
                length += len(chunk) - start
                quoted ^= chunk.count(b'"', start) % 2 == 1
    except OSError as unopened:
        raise UnreadableSeriesFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    return max(longest, length)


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


def _build_unguarded(column: str) -> str:
    return (
        f"CASE WHEN regexp_matches({column}, '^''+[=+\\-@\\t\\r\\n]') "
        f"THEN substr({column}, 2) ELSE {column} END"
    )


def _build_blank_row(columns: Sequence[Column]) -> str:
    return " AND ".join(
        build_blank(f"trim({column.sql_name}, {_WHITESPACE})") for column in columns
    )


def _build_number(text: str, *, decimal_comma: bool) -> str:
    """The number a cell's trimmed ``text`` stands for, as the UI's ``readValue`` reads it,
    or NULL. Not ``TRY_CAST``, which takes ``1_000`` and ``1e400``."""
    comma_branch = (
        f"WHEN regexp_full_match({text}, '{DECIMAL_COMMA}') "
        f"THEN {_build_finite(f"CAST(replace({text}, ',', '.') AS DOUBLE)")} "
        if decimal_comma
        else ""
    )
    return (
        "CASE "
        f"WHEN regexp_full_match({text}, '{NUMBER}') "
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
