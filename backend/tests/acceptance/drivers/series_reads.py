from __future__ import annotations

import csv
import io
import math
from collections.abc import Collection, Mapping, Sequence
from typing import Any

from tests.acceptance.drivers.interfaces import SeriesKey

MISSING_VERSION = "0123456789abcdef"

# A cell that starts with one of these runs as a formula in a spreadsheet, so the sheet
# writes a quote before it, as `frontend/src/lib/formula-guard.ts` does.
_FORMULA_STARTS = ("=", "+", "-", "@")
_GUARD = "'"
_UNIT = " ["


def read_held(body: Mapping[str, Any], url_tokens: Mapping[str, str]) -> dict[SeriesKey, Any]:
    """The series of a read's body, keyed by component type rather than url token.
    ``url_tokens`` maps each url token to its component type."""
    return {
        (url_tokens[token], name, attribute): values
        for token, attributes in body["series"].items()
        for attribute, components in attributes.items()
        for name, values in components.items()
    }


def confirm_read(
    held: Mapping[SeriesKey, Sequence[Any]],
    timesteps: Sequence[str],
    series: Mapping[SeriesKey, Sequence[float]],
    snapshots: Sequence[str],
) -> None:
    if list(timesteps) != list(snapshots):
        raise AssertionError(f"expected the read over {list(snapshots)}, found {list(timesteps)}")
    if set(held) != set(series):
        raise AssertionError(f"expected the read to hold {sorted(series)}, found {sorted(held)}")
    for key, expected in series.items():
        found = [parse_number(value) for value in held[key]]
        if not match_values(found, expected):
            raise AssertionError(f"expected {key} to hold {list(expected)}, found {held[key]}")


def confirm_holds_only(held: Collection[SeriesKey], keys: Collection[SeriesKey], what: str) -> None:
    if set(held) != set(keys):
        raise AssertionError(f"expected the {what} to hold {sorted(keys)}, found {sorted(held)}")


def confirm_listed(held: Mapping[SeriesKey, Any], lengths: Mapping[SeriesKey, int]) -> None:
    if dict(held) != dict(lengths):
        raise AssertionError(f"expected the list {dict(lengths)}, found {dict(held)}")


def confirm_read_one(
    found: Sequence[Any],
    timesteps: Sequence[str],
    values: Sequence[float],
    snapshots: Sequence[str],
) -> None:
    numbers = [parse_number(value) for value in found]
    if list(timesteps) != list(snapshots) or not match_values(numbers, values):
        raise AssertionError(
            f"expected {list(values)} over {list(snapshots)}, found {list(found)} over "
            f"{list(timesteps)}"
        )


def confirm_sheet(
    text: str, columns: Mapping[str, Sequence[float]], snapshots: Sequence[str]
) -> None:
    rows = list(csv.reader(io.StringIO(text)))
    header, body = rows[0], rows[1:]
    names = [_parse_column_name(cell) for cell in header[1:]]
    if names != list(columns):
        raise AssertionError(f"expected the sheet's columns {list(columns)}, found {names}")
    labels = [_remove_guard(row[0]) for row in body]
    if labels != list(snapshots):
        raise AssertionError(f"expected the sheet over {list(snapshots)}, found {labels}")
    for position, (name, expected) in enumerate(columns.items(), start=1):
        found = [parse_number(row[position]) for row in body]
        if not match_values(found, expected):
            raise AssertionError(
                f"expected column {name!r} to hold {list(expected)}, found {found}"
            )


def confirm_sheet_guards(text: str, texts: Sequence[str]) -> None:
    rows = list(csv.reader(io.StringIO(text)))
    header = rows[0]
    cells = [header[0], *(row[0] for row in rows[1:]), *map(_remove_unit, header[1:])]
    for wanted in texts:
        if not wanted.startswith(_FORMULA_STARTS) or _GUARD + wanted not in cells:
            raise AssertionError(f"expected the sheet to guard {wanted!r}, found {cells}")


def parse_number(value: Any) -> float:
    """JSON holds no NaN or infinity as a number, so a read writes them as text."""
    return float(value)


def match_values(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        (math.isnan(left) and math.isnan(right)) or math.isclose(left, right)
        for left, right in zip(found, expected, strict=True)
    )


def _remove_guard(cell: str) -> str:
    return cell.removeprefix(_GUARD)


def _parse_column_name(cell: str) -> str:
    return _remove_unit(_remove_guard(cell))


def _remove_unit(cell: str) -> str:
    """A column's header is its component's name, then its unit in square brackets."""
    name, _, _ = cell.rpartition(_UNIT)
    return name or cell
