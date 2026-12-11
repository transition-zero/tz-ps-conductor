from __future__ import annotations

import calendar
import csv
import io
import re
from collections import Counter
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field
from tz_ps_models import NulCharacterError, validate_storable_text

from tz_ps_http.mcp.errors import TimeAxisError
from tz_ps_http.mcp.paths import validate_path_in_folder

MAX_TIMESTEPS = 100_000
# A header row, then a label in each row, then a blank last line.
_MAX_CSV_LINES = MAX_TIMESTEPS + 2
_MINUTE_STEPS = frozenset({1, 5, 10, 15, 20, 30})
_LAST_MOMENT = datetime(9999, 12, 31, 23, 59, 59, 999_000, tzinfo=UTC)
_LABEL = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$")
_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_DATE_LIKE = re.compile(r"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?")
_TIMESTEP_HEADER = re.compile(r"^timesteps?$", re.IGNORECASE)
_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
_NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
_DECIMAL_COMMA = re.compile(r"^[+-]?(\d+,?\d*|,\d+)([eE][+-]?\d+)?$")


class Connector(StrEnum):
    """Whether the axis runs for a length or stops at an end."""

    FOR = "for"
    UNTIL = "until"


class Step(StrEnum):
    """The gap between timesteps. ``custom`` takes ``every`` and ``every_unit``."""

    HOURLY = "hourly"
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    YEARLY = "yearly"
    CUSTOM = "custom"


class StepUnit(StrEnum):
    """The unit of a custom step. A week is seven days."""

    MINUTES = "minutes"
    HOURS = "hours"
    DAYS = "days"
    MONTHS = "months"
    YEARS = "years"


class LengthUnit(StrEnum):
    """The unit of a ``for`` length. It is never shorter than the step."""

    MINUTES = "minutes"
    HOURS = "hours"
    DAYS = "days"
    WEEKS = "weeks"
    MONTHS = "months"
    YEARS = "years"


_PRESETS: dict[Step, tuple[int, StepUnit]] = {
    Step.HOURLY: (1, StepUnit.HOURS),
    Step.DAILY: (1, StepUnit.DAYS),
    Step.WEEKLY: (7, StepUnit.DAYS),
    Step.MONTHLY: (1, StepUnit.MONTHS),
    Step.QUARTERLY: (3, StepUnit.MONTHS),
    Step.YEARLY: (1, StepUnit.YEARS),
}
_LENGTH_ORDER = (
    LengthUnit.MINUTES,
    LengthUnit.HOURS,
    LengthUnit.DAYS,
    LengthUnit.WEEKS,
    LengthUnit.MONTHS,
    LengthUnit.YEARS,
)
_LENGTH_FROM = {
    StepUnit.MINUTES: 0,
    StepUnit.HOURS: 1,
    StepUnit.DAYS: 2,
    StepUnit.MONTHS: 2,
    StepUnit.YEARS: 2,
}
_FIXED = {
    StepUnit.MINUTES: timedelta(minutes=1),
    StepUnit.HOURS: timedelta(hours=1),
    StepUnit.DAYS: timedelta(days=1),
    LengthUnit.MINUTES: timedelta(minutes=1),
    LengthUnit.HOURS: timedelta(hours=1),
    LengthUnit.DAYS: timedelta(days=1),
    LengthUnit.WEEKS: timedelta(weeks=1),
}


class TimeSpan(BaseModel):
    """One time axis, defined as the page's Define tab defines it.

    ``start`` is ``YYYY-MM-DDTHH:MM``. ``for`` runs for ``length`` of
    ``length_unit`` and its last step is before that end. ``until`` stops at
    ``until``: a step in days, months or years takes a date and keeps that day, and
    a step in minutes or hours, ``every=24`` hours included, takes a time and keeps a
    step at that time. ``custom`` is the only step that takes ``every`` and
    ``every_unit``.
    """

    model_config = ConfigDict(extra="forbid")

    start: str
    connector: Connector
    step: Step
    length: int | None = None
    length_unit: LengthUnit | None = None
    until: str | None = None
    every: int | None = None
    every_unit: StepUnit | None = None


class TimeCsv(BaseModel):
    """Timestep labels read from one column of a CSV file in the import folder.
    ``path`` is a name relative to that folder, or an absolute path inside it.

    ``column`` is that column's header, or its number starting at 1. A first
    cell ``timestep`` or ``timesteps``, one that is not a date when the next
    cell is, or one of text above a column of numbers, is a header and is not a
    timestep. A column of numbers is refused unless each is whole.
    """

    model_config = ConfigDict(extra="forbid")

    path: str
    column: str | int = Field(description="The column's header, or its number starting at 1.")


def read_timesteps(
    timesteps: list[str] | None,
    span: TimeSpan | None,
    csv_file: TimeCsv | None,
    *,
    allowed_folder: Path,
) -> list[str] | None:
    """The labels to store, or None when the network is left with no time axis."""
    chosen = sum(item is not None for item in (timesteps, span, csv_file))
    if chosen > 1:
        raise TimeAxisError("Pass one time axis: timesteps, a span, or a csv.")
    if span is not None:
        return build_span_labels(span)
    if csv_file is not None:
        return read_csv_labels(
            validate_path_in_folder(csv_file.path, allowed_folder), csv_file.column
        )
    if timesteps is None:
        return None
    if len(timesteps) > MAX_TIMESTEPS:
        raise TimeAxisError(
            f"At most {MAX_TIMESTEPS:,} timesteps; this axis has {len(timesteps):,}."
        )
    repeated = [label for label, count in Counter(timesteps).items() if count > 1]
    if repeated:
        raise TimeAxisError(
            f"The label {repeated[0]!r} is named more than once; each timestep takes a "
            "label of its own."
        )
    return timesteps


def build_span_labels(span: TimeSpan) -> list[str]:
    every, unit = _parse_step(span)
    first = _parse_start(span.start)
    exclusive = _calculate_exclusive_end(span, first, unit)
    count = _calculate_count(first, exclusive, every, unit)
    if count > MAX_TIMESTEPS:
        raise TimeAxisError(f"At most {MAX_TIMESTEPS:,} timesteps; this axis has {count:,}.")
    return [_build_label(first, index, every, unit) for index in range(count)]


def read_csv_labels(file: Path, column: str | int) -> list[str]:
    with open_csv_rows(file) as (delimiter, numbered):
        rows = list(numbered)
    if not rows:
        raise TimeAxisError("The file holds no labels.")
    index = _get_column_index(rows[0][1], column, max(len(cells) for _, cells in rows))
    labels = _parse_column_labels(
        rows, index, is_named=not _is_column_number(column), semicolon=delimiter == ";"
    )
    if len(labels) > MAX_TIMESTEPS:
        raise TimeAxisError(f"At most {MAX_TIMESTEPS:,} timesteps; the file has {len(labels):,}.")
    return labels


@contextmanager
def open_csv_rows(file: Path) -> Iterator[tuple[str, Iterator[tuple[int, list[str]]]]]:
    """Read one CSV record at a time, excluding blank records at the end."""
    if not file.is_file():
        raise TimeAxisError(f"no CSV file at {file}")
    try:
        with file.open(encoding="utf-8-sig", newline="") as stream:
            sample = stream.read(4096)
            if sample and not sample.endswith(("\r", "\n")):
                sample += stream.readline()
            delimiter = _parse_delimiter(sample)
            stream.seek(0)
            reader = csv.reader(stream, delimiter=delimiter)

            def iterate_rows() -> Iterator[tuple[int, list[str]]]:
                blank = 0
                for number, cells in enumerate(reader, start=1):
                    if reader.line_num > _MAX_CSV_LINES:
                        raise TimeAxisError(
                            f"At most {MAX_TIMESTEPS:,} timesteps; the file has more rows."
                        )
                    if all(not cell.strip() for cell in cells):
                        blank += 1
                        continue
                    for skipped in range(number - blank, number):
                        yield skipped, []
                    blank = 0
                    yield number, cells

            yield delimiter, iterate_rows()
    except UnicodeError as failure:
        raise TimeAxisError(f"Could not read {file} as text.") from failure
    except PermissionError as failure:
        raise TimeAxisError(f"This server cannot read {file}.") from failure


def _parse_step(span: TimeSpan) -> tuple[int, StepUnit]:
    if span.step is Step.CUSTOM:
        if span.every is None or span.every_unit is None:
            raise TimeAxisError("A custom step needs every and every_unit.")
        if span.every < 1:
            raise TimeAxisError(f"Enter a whole number of {span.every_unit.value} of at least 1.")
        if span.every_unit is StepUnit.MINUTES and span.every not in _MINUTE_STEPS:
            raise TimeAxisError("Enter 1, 5, 10, 15, 20 or 30 minutes.")
        return span.every, span.every_unit
    if span.every is not None or span.every_unit is not None:
        raise TimeAxisError(
            f"{span.step.value} sets its own step; leave every and every_unit out, or use custom."
        )
    return _PRESETS[span.step]


def _parse_start(value: str) -> datetime:
    parsed = _find_label(value)
    if parsed is None:
        raise TimeAxisError("start must be YYYY-MM-DDTHH:MM, as in 2030-01-01T00:00.")
    return parsed


def _calculate_exclusive_end(span: TimeSpan, first: datetime, unit: StepUnit) -> datetime:
    if span.connector is Connector.FOR:
        return _calculate_length_end(span, first, unit)
    until = _find_until(span.until, unit)
    if until is None:
        expected = "YYYY-MM-DDTHH:MM" if _is_under_a_day(unit) else "YYYY-MM-DD"
        raise TimeAxisError(f"until must be {expected}.")
    if _is_under_a_day(unit):
        if until < first:
            raise TimeAxisError("The end is before the start.")
        return until + timedelta(milliseconds=1)
    if first.date() > until.date():
        raise TimeAxisError("The end date is before the start.")
    try:
        return until + timedelta(days=1)
    except OverflowError:
        raise TimeAxisError("The axis would pass the year 9999.") from None


def _calculate_length_end(span: TimeSpan, first: datetime, unit: StepUnit) -> datetime:
    if span.length is None or span.length_unit is None:
        raise TimeAxisError("A for axis needs length and length_unit.")
    if span.length < 1:
        raise TimeAxisError("Enter a whole number of at least 1.")
    allowed = _LENGTH_ORDER[_LENGTH_FROM[unit] :]
    if span.length_unit not in allowed:
        names = ", ".join(item.value for item in allowed)
        raise TimeAxisError(f"A {span.step.value} step's length is in {names}.")
    try:
        return _calculate_moment_after_length(first, span.length, span.length_unit)
    except (ValueError, OverflowError):
        raise TimeAxisError("The axis would pass the year 9999.") from None


def _find_until(value: str | None, unit: StepUnit) -> datetime | None:
    if value is None:
        return None
    value = value.strip()
    if _is_under_a_day(unit):
        return _find_label(value)
    match = _DATE.match(value) or _LABEL.match(value)
    if match is None:
        return None
    return _find_moment(int(match[1]), int(match[2]), int(match[3]), 0, 0, 0, 0)


def _calculate_count(first: datetime, exclusive: datetime, every: int, unit: StepUnit) -> int:
    # A step at the exclusive end is not on the axis.
    stop = exclusive - timedelta(milliseconds=1)
    steps = max(0, _calculate_steps_to(first, stop, every, unit))
    if _calculate_moment(first, steps, every, unit) > _LAST_MOMENT:
        raise TimeAxisError("The axis would pass the year 9999.")
    return steps + 1


def _calculate_steps_to(first: datetime, stop: datetime, every: int, unit: StepUnit) -> int:
    months = _find_month_step(every, unit)
    if months is None:
        delta = stop - first
        if delta < timedelta(0):
            return -1
        return delta // (every * _FIXED[unit])
    apart = _calculate_months_apart(first, stop)
    steps = apart // months
    return steps - 1 if _calculate_moment(first, steps, every, unit) > stop else steps


def _build_label(first: datetime, index: int, every: int, unit: StepUnit) -> str:
    at = _calculate_moment(first, index, every, unit)
    text = at.strftime("%Y-%m-%d %H:%M")
    return text if at.second == 0 else f"{text}:{at.second:02d}"


def _calculate_moment(first: datetime, index: int, every: int, unit: StepUnit) -> datetime:
    months = _find_month_step(every, unit)
    if months is None:
        return first + index * every * _FIXED[unit]
    # From the start, never from the previous label, which would lose the 31st
    # after February.
    return _calculate_moment_after_months(first, index * months)


def _find_month_step(every: int, unit: StepUnit) -> int | None:
    if unit is StepUnit.YEARS:
        return 12 * every
    if unit is StepUnit.MONTHS:
        return every
    return None


def _calculate_moment_after_length(start: datetime, count: int, unit: LengthUnit) -> datetime:
    if unit is LengthUnit.MONTHS:
        return _calculate_moment_after_months(start, count)
    if unit is LengthUnit.YEARS:
        return _calculate_moment_after_months(start, 12 * count)
    return start + count * _FIXED[unit]


def _calculate_moment_after_months(start: datetime, months: int) -> datetime:
    total = start.month - 1 + months
    year = start.year + total // 12
    month = total % 12 + 1
    day = min(start.day, _calculate_last_day(year, month))
    return start.replace(year=year, month=month, day=day)


def _calculate_months_apart(first: datetime, second: datetime) -> int:
    return (second.year - first.year) * 12 + second.month - first.month


def _calculate_last_day(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def _is_under_a_day(unit: StepUnit) -> bool:
    return unit in (StepUnit.MINUTES, StepUnit.HOURS)


def _find_label(value: str) -> datetime | None:
    match = _LABEL.match(value.strip())
    if match is None:
        return None
    hour, minute, second = (int(match[index] or 0) for index in (4, 5, 6))
    if hour > 23 or minute > 59 or second > 59:
        return None
    fraction = match[7]
    millisecond = 0 if fraction is None else int(float(f"0.{fraction}") * 1000)
    return _find_moment(
        int(match[1]), int(match[2]), int(match[3]), hour, minute, second, millisecond
    )


def _find_moment(
    year: int, month: int, day: int, hour: int, minute: int, second: int, millisecond: int
) -> datetime | None:
    if not 1 <= month <= 12:
        return None
    try:
        return datetime(year, month, day, hour, minute, second, millisecond * 1000, tzinfo=UTC)
    except ValueError:
        return None


def _parse_delimiter(text: str) -> str:
    sample = "\n".join(line for line in text.splitlines() if line.strip())
    try:
        guess = csv.Sniffer().sniff(sample[:4096], delimiters=",;\t|").delimiter
    except csv.Error:
        guess = ","
    if guess == "," and _is_even_on_semicolon(text):
        return ";"
    return guess


def _parse_cell(row: list[str], index: int) -> str:
    return normalise_cell(row[index].strip()) if index < len(row) else ""


def _is_header(first: str, second: str | None, below: Sequence[str], *, semicolon: bool) -> bool:
    """``below`` holds every cell under ``first``."""
    return (
        _TIMESTEP_HEADER.match(first) is not None
        or (
            second is not None
            and _DATE_LIKE.match(first) is None
            and _DATE_LIKE.match(second) is not None
        )
        or (
            first != ""
            and bool(below)
            and not _is_number(first, semicolon=semicolon)
            and all(_is_number(cell, semicolon=semicolon) for cell in below)
        )
    )


def _validate_no_decimal_column(body: Sequence[tuple[int, str]], *, semicolon: bool) -> None:
    """A column of decimal numbers is a series of values named as the timesteps by
    mistake. Whole numbers stay labels: 1, 2, 3 is an axis."""
    if not all(_is_number(cell, semicolon=semicolon) for _, cell in body):
        return
    for number, cell in body:
        try:
            value = Decimal(cell.replace(",", "."))
        except InvalidOperation as failure:
            raise TimeAxisError(
                f"Row {number} holds {cell}, whose exponent is out of range."
            ) from failure
        if value != value.to_integral_value():
            raise TimeAxisError(
                f"Row {number} holds {cell}, and each cell of the column is a number, so "
                "the column holds values, not timestep labels. Name the column of labels."
            )


def _is_even_on_semicolon(text: str) -> bool:
    parsed = [
        cells
        for cells in csv.reader(io.StringIO(text), delimiter=";")
        if any(cell.strip() for cell in cells)
    ]
    width = len(parsed[0]) if parsed else 0
    return (
        width >= 2
        and all(len(cells) == width for cells in parsed)
        and any(_is_number(cell, semicolon=True) for cells in parsed for cell in cells)
    )


def _is_number(cell: str, *, semicolon: bool) -> bool:
    text = cell.strip()
    return _NUMBER.match(text) is not None or (semicolon and _DECIMAL_COMMA.match(text) is not None)


def _is_column_number(column: str | int) -> bool:
    return isinstance(column, int) or column.isdigit()


def _get_column_index(first: list[str], column: str | int, width: int) -> int:
    if isinstance(column, int) or column.isdigit():
        number = int(column)
        if number < 1 or number > width:
            raise TimeAxisError(f"column {number} is outside the file's {width} columns.")
        return number - 1
    names = [cell.strip() for cell in first]
    exact = [index for index, name in enumerate(names) if name == column]
    folded = [index for index, name in enumerate(names) if name.casefold() == column.casefold()]
    found = exact or (folded if len(folded) == 1 else [])
    if len(found) != 1:
        raise TimeAxisError(f"no column {column!r}; the first row is {names}.")
    return found[0]


def _parse_column_labels(
    rows: list[tuple[int, list[str]]], index: int, *, is_named: bool, semicolon: bool
) -> list[str]:
    """A column chosen by its header always has that header in row 1."""
    cells = [(number, _parse_cell(row, index)) for number, row in rows]
    first = cells[0][1] if cells else None
    second = cells[1][1] if len(cells) > 1 else None
    below = [cell for _, cell in cells[1:]]
    header = is_named or (
        first is not None and _is_header(first, second, below, semicolon=semicolon)
    )
    body = cells[1:] if header else cells
    if not body:
        raise TimeAxisError("The file holds no labels.")
    _validate_no_decimal_column(body, semicolon=semicolon)
    seen: dict[str, int] = {}
    labels: list[str] = []
    for number, label in body:
        if label == "":
            raise TimeAxisError(f"Row {number} has no label.")
        try:
            validate_storable_text(label)
        except NulCharacterError:
            raise TimeAxisError(f"Row {number} holds a character that cannot be stored.") from None
        earlier = seen.get(label)
        if earlier is not None:
            raise TimeAxisError(f"Row {number} repeats {label} from row {earlier}.")
        seen[label] = number
        labels.append(label)
    return labels


def normalise_cell(text: str) -> str:
    return text[1:] if _GUARDED.match(text) else text
