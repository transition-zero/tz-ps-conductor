from __future__ import annotations

import csv
import io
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

PREFERRED_DELIMITERS = ",\t|;"

_QUOTE_OR_LINE_END = re.compile('["\r\n]')

_QUOTE_RUN = re.compile('"+')

_LINE_ENDS = "\r\n"

_COPY = "series.csv"

_COPY_CHUNK_BYTES = 1024 * 1024

_DUCKDB_MAX_LINE_SIZE = 2_000_000
"""DuckDB's own ``max_line_size``, kept as the floor."""

NUMBER = r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?"
"""As ``NUMBER`` in ``frontend/src/lib/csv.ts``, which ``readValue`` reads a cell by."""

DECIMAL_COMMA = r"[+-]?(\d+(,\d*)?|,\d+)([eE][+-]?\d+)?"

_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
"""As ``GUARDED`` in ``frontend/src/lib/formula-guard.ts``."""

UI_WHITESPACE = "".join(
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

    def build_blank_label(self, label: str) -> str:
        return build_blank(label)

    def build_cell(self, cell: str) -> str:
        return f"nullif(trim({cell}, {encode_literal(UI_WHITESPACE)}), '')"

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
            "hive_partitioning = false, "
            f"max_line_size = {max(_DUCKDB_MAX_LINE_SIZE, self.longest_record + 1)}, "
            "new_line = '\\n')"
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
            self.quoted = before in _LINE_ENDS or before in PREFERRED_DELIMITERS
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
        if after in _LINE_ENDS or after in PREFERRED_DELIMITERS:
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


def find_delimiter(records: Sequence[str]) -> str:
    """Sniffed from the first complete records: a delimiter fits when it splits each into
    the same number of cells, two or more. As ``set_timesteps`` reads a timestep file, a
    semicolon wins over a comma that also fits only when a cell reads as a number on it.
    Cells are split by ``_parse_fields``, so no delimiter's probe reads a long record as
    one cell."""
    filled = [record for record in records if record.strip()]
    fitting = [delimiter for delimiter in PREFERRED_DELIMITERS if _is_even_on(filled, delimiter)]
    if "," in fitting and ";" in fitting and _holds_a_semicolon_number(filled):
        return ";"
    return fitting[0] if fitting else ","


def read_sample_records(stream: IO[str]) -> list[str]:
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
    pattern = re.compile(f'(?:"")+|["{re.escape(delimiter)}]')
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
        elif not quoted:
            pieces.append(found.group())
            position = found.end()
        elif found.end() - index >= 2:
            pieces.append('"' * ((found.end() - index) // 2))
            position = found.end()
        elif record[position : position + 1] in ("", delimiter, "\r", "\n"):
            quoted = False
        else:
            pieces.append('"')
    pieces.append(record[position:])
    fields.append("".join(pieces))
    return fields


def _holds_a_semicolon_number(records: Sequence[str]) -> bool:
    return any(
        re.fullmatch(NUMBER, cell.strip()) or re.fullmatch(DECIMAL_COMMA, cell.strip())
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


def normalise_guarded(text: str) -> str:
    return text[1:] if _GUARDED.match(text) else text


def _build_unguarded(column: str) -> str:
    return (
        f"CASE WHEN regexp_matches({column}, '^''+[=+\\-@\\t\\r\\n]') "
        f"THEN substr({column}, 2) ELSE {column} END"
    )


def _build_blank_row(columns: Sequence[Column]) -> str:
    return " AND ".join(
        build_blank(f"trim({column.sql_name}, {encode_literal(UI_WHITESPACE)})")
        for column in columns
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
