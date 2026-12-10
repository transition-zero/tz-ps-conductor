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

from tz_ps_models import ComponentType, ParameterType, SeriesSupport, ValueType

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
    UI_WHITESPACE,
    find_delimiter,
    normalise_guarded,
    read_sample_records,
)

_NAME = "name"

_DELIMITERS = ",;\t|"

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

_INFINITY = re.compile(r"\+?inf(inity)?", re.IGNORECASE)

_NEGATIVE_INFINITY = re.compile(r"-inf(inity)?", re.IGNORECASE)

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
        reader = csv.reader(stream, delimiter=delimiter, strict=True)
        try:
            header = next(reader, None)
            if header is None:
                raise UnreadableComponentFileError(path, "it holds no header row")
            if not any(cell.strip(UI_WHITESPACE) for cell in header):
                raise UnreadableComponentFileError(
                    path, "its first row is blank, where the header must be"
                )
            columns = _list_columns(path, header, component_type)
            return _list_edits(path, component_type, columns, reader, delimiter)
        except csv.Error as malformed:
            raise UnreadableComponentFileError(
                path, f"it cannot be read as CSV at line {reader.line_num}: {malformed}"
            ) from None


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
    try:
        with path.open(encoding="utf-8-sig", newline="") as stream:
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
    """The sniffed delimiter, unless it splits no ``name`` out of the header: the sniff
    wants every sampled record to be one width, which a blank or ragged record breaks.
    The one delimiter that does then wins, if only one does."""
    sniffed = find_delimiter(records)
    if not records or _holds_name(records[0], sniffed):
        return sniffed
    named = [delimiter for delimiter in _DELIMITERS if _holds_name(records[0], delimiter)]
    return named[0] if len(named) == 1 else sniffed


def _holds_name(header: str, delimiter: str) -> bool:
    try:
        cells = next(csv.reader(io.StringIO(header, newline=""), delimiter=delimiter, strict=True))
    except (csv.Error, StopIteration):
        return False
    return any(cell.strip(UI_WHITESPACE) == _NAME for cell in cells)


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
    return normalise_guarded(cell)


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
    digits grouped by commas. A number past a double's range is refused, not read as an
    infinity nobody wrote."""
    number: float | None = None
    if _NUMBER.fullmatch(text):
        number = float(text)
    elif delimiter == ";" and _DECIMAL_COMMA.fullmatch(text):
        number = float(text.replace(",", ".", 1))
    elif (non_finite := _find_non_finite(text)) is not None:
        if _can_hold_non_finite(parameter_type):
            return non_finite
    elif (digits := _remove_grouping(text)) is not None and _NUMBER.fullmatch(digits):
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
