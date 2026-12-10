from __future__ import annotations

import csv
import re
from collections.abc import Collection, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import IO, override

from tz_ps_conductor.errors import UnreadableSeriesFileError
from tz_ps_conductor.series_file_columns import (
    Column,
    build_blank,
    copy_file,
    encode_literal,
    list_named_columns,
    locate_unreadable_file,
    write_columns,
)
from tz_ps_conductor.series_patch import SeriesChangeTable, SeriesSource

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
            copy = copy_file(self.path, Path(folder) / _COPY)
            delimiter = _read_delimiter(self.path, copy)
            headers = _read_headers(self.path, copy, delimiter)
            file = _CsvFile(self.path, copy, delimiter, len(headers), "" in self.timesteps)
            columns = list_named_columns(
                self.path,
                [_normalise_guarded(header) for header in headers],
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
        position: its names are ``_read_headers``' to read, keeping their case. Given an
        axis that holds ``""``, a blank label is ``""`` on a row that holds a value in
        ``columns``, and NULL on any other.

        DuckDB parses every column of a row whatever the statement reads, so each read
        holds a block of whole rows for each thread."""
        types = ", ".join(f"'c{position}': 'VARCHAR'" for position in range(self.width))
        read = (
            f"read_csv({encode_literal(self.copy.as_posix())}, header = true, "
            f"columns = {{{types}}}, delim = {encode_literal(self.delimiter)}, "
            "quote = '\"', escape = '\"', "
            "auto_detect = false, strict_mode = true, null_padding = false)"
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


def _normalise_guarded(text: str) -> str:
    return text[1:] if _GUARDED.match(text) else text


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
