from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tests.acceptance.drivers.solved_values import TOLERANCE

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.drivers.interfaces import DerivedValueCells, ExpressionProblem


@dataclass(frozen=True)
class CalculatedRow:
    component: str | None
    total: float | None
    values: tuple[float | None, ...] | None
    """The value at each snapshot, None for a cell that holds none. None where there is no
    time dimension."""


@dataclass(frozen=True)
class CalculatedValue:
    """One derived value as a driver read it back: its rows, or the problem that left it
    with none."""

    name: str
    unit: str
    dimensions: tuple[str, ...]
    rows: tuple[CalculatedRow, ...] | None
    problem: ExpressionProblem | None


def find_calculated(calculated: Sequence[CalculatedValue], name: str) -> CalculatedValue:
    for value in calculated:
        if value.name == name:
            return value
    raise AssertionError(
        f"expected derived value {name!r} worked out, found {[value.name for value in calculated]}"
    )


def confirm_cells(found: CalculatedValue, expected: DerivedValueCells) -> None:
    if found.rows is None:
        raise AssertionError(
            f"expected {found.name!r} to work out to {expected}, found the problem {found.problem}"
        )
    if found.dimensions != expected.dimensions:
        raise AssertionError(
            f"expected {found.name!r} over {expected.dimensions}, found {found.dimensions}"
        )
    wanted = dict(expected.rows)
    for row in found.rows:
        listed = wanted.pop(row.component, None)
        held = [row.total] if row.values is None else list(row.values)
        if listed is None and row.total is not None:
            raise AssertionError(
                f"expected {found.name!r} to hold no value for {row.component!r}, found {row}"
            )
        if listed is not None and not _match(held, listed):
            raise AssertionError(
                f"expected {found.name!r} to hold {list(listed)} for {row.component!r}, found {row}"
            )
    if wanted:
        raise AssertionError(
            f"expected {found.name!r} to hold rows {sorted(wanted, key=str)}, found {found.rows}"
        )


def confirm_row_total(found: CalculatedValue, component: str | None, total: float) -> None:
    rows = [row for row in found.rows or () if row.component == component]
    if len(rows) != 1 or not _match([rows[0].total], [total]):
        raise AssertionError(
            f"expected {found.name!r} to total {total!r} for {component!r}, found rows "
            f"{found.rows} and the problem {found.problem}"
        )


def confirm_only_row_total(found: CalculatedValue, component: str | None, total: float) -> None:
    rows = found.rows or ()
    if len(rows) != 1 or rows[0].component != component or not _match([rows[0].total], [total]):
        raise AssertionError(
            f"expected {found.name!r} to work out to one row for {component!r} totalling "
            f"{total!r}, found rows {found.rows} and the problem {found.problem}"
        )


def confirm_total(found: CalculatedValue, total: float) -> None:
    rows = found.rows or ()
    if len(rows) != 1 or not _match([rows[0].total], [total]):
        raise AssertionError(
            f"expected {found.name!r} to work out to one row totalling {total!r}, found rows "
            f"{found.rows} and the problem {found.problem}"
        )


def confirm_problem(found: CalculatedValue, expected: ExpressionProblem) -> None:
    if found.rows is not None or found.problem != expected:
        raise AssertionError(
            f"expected {found.name!r} to work out to no value with the problem {expected}, "
            f"found rows {found.rows} and the problem {found.problem}"
        )


def _match(found: Sequence[float | None], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        held is not None
        and (
            (math.isnan(held) and math.isnan(wanted))
            or math.isclose(held, wanted, rel_tol=TOLERANCE, abs_tol=TOLERANCE)
        )
        for held, wanted in zip(found, expected, strict=True)
    )


@dataclass(frozen=True)
class ReadPreview:
    """A reference's preview as a driver read it back. ``value`` is named for the
    reference."""

    matched: int
    components: tuple[str, ...]
    snapshots: tuple[str, ...]
    value: CalculatedValue


def get_preview(preview: ReadPreview | None) -> ReadPreview:
    if preview is None:
        raise AssertionError("expected a preview, found none")
    return preview


def confirm_preview_matched(preview: ReadPreview, count: int, names: Sequence[str]) -> None:
    if (preview.matched, list(preview.components)) != (count, list(names)):
        raise AssertionError(
            f"expected the preview to match {count} components and show {list(names)}, found "
            f"{preview.matched} and {list(preview.components)}"
        )


def confirm_preview_holds(preview: ReadPreview, cells: DerivedValueCells | None) -> None:
    if cells is not None:
        confirm_cells(preview.value, cells)
    elif preview.value.rows is not None or preview.value.problem is not None:
        raise AssertionError(
            f"expected the preview to hold no value and no problem, found rows "
            f"{preview.value.rows} and the problem {preview.value.problem}"
        )
    if preview.value.problem is not None:
        raise AssertionError(f"expected the preview with no problem, found {preview.value.problem}")


def confirm_preview_snapshots(preview: ReadPreview, snapshots: Sequence[str]) -> None:
    if list(preview.snapshots) != list(snapshots):
        raise AssertionError(
            f"expected the preview to cover {list(snapshots)}, found {list(preview.snapshots)}"
        )
