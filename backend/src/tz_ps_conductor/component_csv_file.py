from __future__ import annotations

import csv
import io
import math
import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

from tz_ps_models import (
    ComponentType,
    NulCharacterError,
    ParameterType,
    SeriesSupport,
    ValueType,
    validate_storable_text,
)

from tz_ps_conductor.component_edits import ComponentEdit, ComponentEditKind
from tz_ps_conductor.errors import (
    ComponentFileInvalidCellError,
    ComponentFileNameMissingError,
    ComponentFileRepeatedColumnError,
    ComponentFileRepeatedNameError,
    ComponentFileUnknownAttributeError,
    UnreadableComponentFileError,
)
from tz_ps_conductor.series_csv_file import (
    DECIMAL_COMMA,
    NUMBER,
    PREFERRED_DELIMITERS,
    UI_WHITESPACE,
    find_delimiter,
    normalise_guarded,
    read_sample_records,
)

_NAME = "name"

_LINE_ENDS = "\r\n"

_MOST_SAFE_INTEGER = 2**53 - 1
"""JavaScript's ``Number.MAX_SAFE_INTEGER``, past which the UI cannot hold an int exactly."""

# re.ASCII on each: without it ``\d`` takes any script's digits, which ``float`` and
# ``int`` then read.
_NUMBER = re.compile(NUMBER, re.ASCII)

_DECIMAL_COMMA = re.compile(DECIMAL_COMMA, re.ASCII)

_GROUPED = re.compile(r"[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?", re.ASCII)
"""As ``GROUPED`` in ``frontend/src/features/components/utils.ts``: a comma groups digits
in threes, or it is no grouping."""

_TOO_LARGE = "a whole number too large to keep exactly"

_WHOLE = re.compile(r"[+-]?\d+", re.ASCII)

# re.ASCII on both: without it re.IGNORECASE matches the dotless ``ı`` to ``i``, which the
# UI refuses.
_INFINITY = re.compile(r"\+?inf(inity)?", re.IGNORECASE | re.ASCII)

_NEGATIVE_INFINITY = re.compile(r"-inf(inity)?", re.IGNORECASE | re.ASCII)

_NON_FINITE_DEFAULTS = frozenset({"Infinity", "-Infinity", "NaN"})
"""A float whose default is one of these takes NaN and the infinities, as the UI's
``takesNonFinite`` reads an ``ExtendedFloat``."""

_NUMERIC_VALUE_TYPES = (ValueType.INT, ValueType.FLOAT)

_SERIES_LABEL = re.compile(r"series · \S+", re.IGNORECASE)
"""What the UI's grid export writes for a series."""

_CURVE_LABEL = re.compile(r"curve · \d+ points?", re.IGNORECASE | re.ASCII)
"""What the UI's grid export writes for a curve."""


def read_component_csv(path: Path, component_type: ComponentType) -> list[ComponentEdit]:
    """An edit creating the component each row names, one row per component and one
    column per input attribute of ``component_type``, matched by its name exactly once
    trimmed as the UI trims it.

    A ``name`` column is required, and a name may name one row only. An empty cell leaves
    its attribute unset, and a row whose cells are all empty is passed over. A cell is
    converted by its attribute's ``value_type`` as the UI converts it, with a decimal comma
    read where the delimiter is ``;``. A refusal names the row as a spreadsheet counts it,
    the header being row 1.
    """
    with _open_text(path) as stream:
        delimiter = _find_delimiter_by_name(read_sample_records(stream))
        stream.seek(0)
        record = _RecordLines(stream)
        reader = csv.reader(record, delimiter=delimiter, strict=True)
        headers: list[str] = []
        try:
            rows = _iterate_rows(reader, record)
            columns = _list_columns(path, _read_header(path, rows), component_type)
            headers = [column.header for column in columns]
            return _list_edits(path, component_type, columns, rows, delimiter)
        except csv.Error as malformed:
            where = _build_break_location("".join(record.lines), delimiter, headers)
            raise UnreadableComponentFileError(
                path, f"it cannot be read as CSV at line {reader.line_num}{where}: {malformed}"
            ) from None


class _RecordLines:
    """The lines of the record the CSV reader is reading, so a refusal of it can name the
    column it broke in."""

    def __init__(self, stream: IO[str]) -> None:
        self._stream = stream
        self.lines: list[str] = []

    def __iter__(self) -> Iterator[str]:
        for line in self._stream:
            self.lines.append(line)
            yield line


def _iterate_rows(reader: Iterator[list[str]], record: _RecordLines) -> Iterator[list[str]]:
    """The reader answers a row as soon as its record ends, having read no further."""
    for cells in reader:
        record.lines.clear()
        yield cells


def _read_header(path: Path, rows: Iterator[list[str]]) -> list[str]:
    header = next(rows, None)
    if header is None:
        raise UnreadableComponentFileError(path, "it holds no header row")
    if not any(cell.strip(UI_WHITESPACE) for cell in header):
        raise UnreadableComponentFileError(path, "its first row is blank, where the header must be")
    return header


def _build_break_location(record: str, delimiter: str, headers: Sequence[str]) -> str:
    field = _find_broken_field(record, delimiter)
    if field is None:
        return ""
    named = f" ({headers[field]!r})" if field < len(headers) else ""
    return f", column {field + 1}{named}"


def _find_broken_field(record: str, delimiter: str) -> int | None:
    """The field, counting from 0, where the strict CSV reader refuses ``record``: a closing
    quote followed by neither the delimiter nor a line end, a quote still open at its end,
    or a field that grows past ``csv.field_size_limit()``. As that reader reads one, a quote
    opens a field only as its first character, and a doubled quote inside one is a quote.
    Not the sniff's quote scan, which reads text after a closing quote as part of the field.
    None where the record holds no such break."""
    limit = csv.field_size_limit()
    field = 0
    length = 0
    at_start = True
    quoted = False
    position = 0
    while position < len(record):
        character = record[position]
        position += 1
        if quoted and character == '"':
            following = record[position : position + 1]
            if following == '"':
                position += 1
                length += 1
            elif following and following != delimiter and following not in _LINE_ENDS:
                return field
            else:
                quoted = False
        elif not quoted and character == delimiter:
            field += 1
            length = 0
            at_start = True
            continue
        elif not quoted and character == '"' and at_start:
            quoted = True
        elif not quoted and character in _LINE_ENDS:
            return None
        else:
            length += 1
        if length > limit:
            return field
        at_start = False
    return field if quoted else None


@dataclass(frozen=True)
class _Column:
    position: int
    header: str
    parameter_type: ParameterType | None
    """None for the ``name`` column, and for a column with no header."""

    @property
    def location(self) -> str:
        return f"column {self.position + 1} ({self.header!r})"


class _CellNotParsedError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@contextmanager
def _open_text(path: Path) -> Iterator[IO[str]]:
    """A ``ValueError`` is caught at the open alone, since a ``UnicodeDecodeError`` from a
    read is one too."""
    try:
        opened = path.open(encoding="utf-8-sig", newline="")
    except ValueError as unopenable:
        raise UnreadableComponentFileError(path, f"it cannot be opened: {unopenable}") from None
    except OSError as unopened:
        raise UnreadableComponentFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened
    try:
        with opened as stream:
            yield stream
    except UnicodeDecodeError as undecodable:
        raise UnreadableComponentFileError(path, "it is not UTF-8 text") from undecodable
    except csv.Error as malformed:
        raise UnreadableComponentFileError(path, f"it cannot be read as CSV: {malformed}") from None
    except OSError as unopened:
        raise UnreadableComponentFileError(
            path, f"it cannot be opened: {unopened.strerror}"
        ) from unopened


def _find_delimiter_by_name(records: Sequence[str]) -> str:
    """The sniffed delimiter, unless it does not split the header into cells one of which
    is ``name``: the sniff wants every sampled record to be one width, which a blank or
    ragged record breaks. The one delimiter that does then wins, if only one does. A header
    no delimiter splits keeps the sniffed one, as a file of names alone does."""
    sniffed = find_delimiter(records)
    if not records:
        return sniffed
    splitting = [
        delimiter for delimiter in PREFERRED_DELIMITERS if _can_split_name(records[0], delimiter)
    ]
    return splitting[0] if len(splitting) == 1 else sniffed


def _can_split_name(header: str, delimiter: str) -> bool:
    try:
        cells = next(csv.reader(io.StringIO(header, newline=""), delimiter=delimiter, strict=True))
    except (csv.Error, StopIteration):
        return False
    return len(cells) > 1 and any(cell.strip(UI_WHITESPACE) == _NAME for cell in cells)


def _list_columns(
    path: Path, header: Sequence[str], component_type: ComponentType
) -> list[_Column]:
    headers = [text.strip(UI_WHITESPACE) for text in header]
    if _NAME not in headers:
        raise ComponentFileNameMissingError(path, f"it holds no {_NAME!r} column")
    columns: list[_Column] = []
    first_position_of: dict[str, int] = {}
    for position, text in enumerate(headers):
        parameter_type = None
        if text not in (_NAME, ""):
            parameter_type = component_type.find_parameter_type(text)
            if parameter_type is None or parameter_type.is_output_field:
                raise ComponentFileUnknownAttributeError(
                    path,
                    f"column {position + 1} ({text!r}) names no input attribute of "
                    f"{component_type.name}",
                )
        if text:
            if (first := first_position_of.get(text)) is not None:
                raise ComponentFileRepeatedColumnError(
                    path, f"columns {first + 1} and {position + 1} both name {text!r}"
                )
            first_position_of[text] = position
        columns.append(_Column(position, text, parameter_type))
    return columns


def _list_edits(
    path: Path,
    component_type: ComponentType,
    columns: Sequence[_Column],
    reader: Iterator[list[str]],
    delimiter: str,
) -> list[ComponentEdit]:
    edits: list[ComponentEdit] = []
    first_row_of: dict[str, int] = {}
    for row, cells in enumerate(reader, start=2):
        edit = _build_edit(path, component_type, columns, row, cells, delimiter)
        if edit is None:
            continue
        if (first := first_row_of.get(edit.name)) is not None:
            raise ComponentFileRepeatedNameError(
                path, f"rows {first} and {row} both name {edit.name!r}"
            )
        first_row_of[edit.name] = row
        edits.append(edit)
    return edits


def _build_edit(
    path: Path,
    component_type: ComponentType,
    columns: Sequence[_Column],
    row: int,
    cells: Sequence[str],
    delimiter: str,
) -> ComponentEdit | None:
    if not any(cell.strip(UI_WHITESPACE) for cell in cells):
        return None
    _validate_nothing_past_the_header(path, row, cells, len(columns))
    name = ""
    attributes: dict[str, Any] = {}
    padded = [*cells[: len(columns)], *[""] * (len(columns) - len(cells))]
    for column, cell in zip(columns, padded, strict=True):
        if column.header == _NAME:
            name = normalise_guarded(cell.strip(UI_WHITESPACE))
            if not name:
                raise ComponentFileNameMissingError(
                    path, f"row {row} names no component in {column.location}"
                )
        elif column.parameter_type is None:
            if cell.strip(UI_WHITESPACE):
                raise ComponentFileUnknownAttributeError(
                    path,
                    f"row {row} holds a value in column {column.position + 1}, which has no header",
                )
        else:
            try:
                value = _parse_cell(cell, column.parameter_type, delimiter)
            except _CellNotParsedError as refused:
                raise ComponentFileInvalidCellError(
                    path, f"row {row}, {column.location} holds {refused.reason}"
                ) from None
            if value is not None:
                attributes[column.header] = value
    return ComponentEdit(ComponentEditKind.CREATE, component_type.name, name, attributes)


def _validate_nothing_past_the_header(
    path: Path, row: int, cells: Sequence[str], width: int
) -> None:
    """A row may be shorter than the header, and longer while what is past it is blank,
    as the UI reads one."""
    for position in range(width, len(cells)):
        if cells[position].strip(UI_WHITESPACE):
            raise ComponentFileUnknownAttributeError(
                path, f"row {row} holds a value in column {position + 1}, which has no header"
            )


def _parse_cell(cell: str, parameter_type: ParameterType, delimiter: str) -> Any:
    """None for a blank cell, which leaves its attribute unset."""
    text = normalise_guarded(cell.strip(UI_WHITESPACE))
    if not text:
        return None
    value_type = parameter_type.value_type
    _validate_no_placeholder(text, parameter_type)
    if value_type is ValueType.BOOL:
        return _parse_bool(text)
    if value_type is ValueType.INT:
        return _parse_int(text, delimiter)
    if value_type is ValueType.FLOAT:
        return _parse_float(text, parameter_type, delimiter)
    try:
        return validate_storable_text(normalise_guarded(cell))
    except NulCharacterError:
        raise _CellNotParsedError("the NUL character, which no text may hold") from None


def _validate_no_placeholder(text: str, parameter_type: ParameterType) -> None:
    """A curve is looked for in every numeric attribute, and refused in words true of one
    that takes no curve too: a write path reads which attributes take a curve from the
    framework's model, never from the type."""
    if parameter_type.series_support is not SeriesSupport.NONE and (
        _SERIES_LABEL.fullmatch(text) or text.startswith("[")
    ):
        raise _CellNotParsedError("a series, which is written apart from its component")
    if parameter_type.value_type in _NUMERIC_VALUE_TYPES and (
        _CURVE_LABEL.fullmatch(text) or text.startswith("{")
    ):
        raise _CellNotParsedError(
            "no finite number (a series or curve placeholder is not read from a file)"
        )


def _parse_bool(text: str) -> bool:
    lowered = text.lower()
    if lowered not in ("true", "false"):
        raise _CellNotParsedError("neither true nor false")
    return lowered == "true"


def _parse_int(text: str, delimiter: str) -> int:
    """A comma groups digits only where it is not the decimal mark, which it is in a file
    delimited by ``;``."""
    digits = text if delimiter == ";" else _remove_grouping(text)
    if digits is None or not _WHOLE.fullmatch(digits):
        raise _CellNotParsedError("no whole number")
    significant = digits.lstrip("+-").lstrip("0")
    if len(significant) > len(str(_MOST_SAFE_INTEGER)):
        raise _CellNotParsedError(_TOO_LARGE)
    number = int(significant or "0") * (-1 if digits.startswith("-") else 1)
    if abs(number) > _MOST_SAFE_INTEGER:
        raise _CellNotParsedError(_TOO_LARGE)
    return number


def _parse_float(text: str, parameter_type: ParameterType, delimiter: str) -> float:
    """As the UI's ``readCell``: a number, or a decimal comma in a file delimited by
    ``;``, then NaN or an infinity where the attribute takes one, then a number with its
    digits grouped by commas in any other file, as ``_parse_int`` reads one. A number past
    a double's range is refused, not read as an infinity nobody wrote."""
    number: float | None = None
    if _NUMBER.fullmatch(text):
        number = float(text)
    elif delimiter == ";" and _DECIMAL_COMMA.fullmatch(text):
        number = float(text.replace(",", ".", 1))
    elif (non_finite := _find_non_finite(text)) is not None:
        if _can_hold_non_finite(parameter_type):
            return non_finite
    elif (
        delimiter != ";"
        and (digits := _remove_grouping(text)) is not None
        and _NUMBER.fullmatch(digits)
    ):
        number = float(digits)
    if number is None or not math.isfinite(number):
        raise _CellNotParsedError("no finite number")
    return number


def _find_non_finite(text: str) -> float | None:
    if text.lower() == "nan":
        return math.nan
    if _INFINITY.fullmatch(text):
        return math.inf
    if _NEGATIVE_INFINITY.fullmatch(text):
        return -math.inf
    return None


def _can_hold_non_finite(parameter_type: ParameterType) -> bool:
    default = parameter_type.default
    return isinstance(default, str) and default in _NON_FINITE_DEFAULTS


def _remove_grouping(text: str) -> str | None:
    if "," not in text:
        return text
    return text.replace(",", "") if _GROUPED.fullmatch(text) else None
