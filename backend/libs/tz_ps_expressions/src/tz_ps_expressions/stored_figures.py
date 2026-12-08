"""A figure as a version's metadata holds it (#2801, decision 12). A write works each one
out in ``tz_ps_datawarehouse.figure_metadata``."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from math import isfinite
from typing import Any, TypeIs

from tz_ps_models import Figure

from tz_ps_expressions.figure_inputs import REFUSALS, ChangedInputs, find_figure_inputs
from tz_ps_expressions.figures import list_framework_figures

_FIGURE_PREFIX = "figure:"


def build_figure_key(name: str) -> str:
    return f"{_FIGURE_PREFIX}{name}"


def is_a_figure_key(name: str) -> bool:
    """Whether a version's metadata holds this key because a write stored a figure under
    it, rather than because a solve or a user put a value there."""
    return name.startswith(_FIGURE_PREFIX)


def find_stored_figure(text: str, *, is_grouped: bool = False) -> StoredFigure | None:
    """None for text no release of this code wrote, so a reader shows a dash rather than
    failing on a value another version of the shape left behind.

    `frontend/src/features/visualisation/stored-figure.ts` reads the same text on the other
    side of the wire, and the two must answer the same: a figure the filling job reads as
    present is never worked out again, so one the page cannot draw would stay a dash.
    """
    try:
        held = json.loads(text)
    except (TypeError, *REFUSALS):
        # RecursionError, under RuntimeError, is what the decoder raises for a text of
        # deeply nested lists. A write reads this answer, so no stored text may fail it.
        return None
    if not isinstance(held, Mapping) or not isinstance(held.get("hash"), str):
        return None
    value = held.get("value")
    if value is not None and not _is_number(value):
        return None
    count = held.get("held_cells")
    if not isinstance(count, int) or isinstance(count, bool):
        return None
    rows, other_rows = held.get("rows"), held.get("other_rows")
    if (rows is not None and _find_rows(rows) is None) or (
        other_rows is not None and _find_other_rows(other_rows) is None
    ):
        return None
    if is_grouped and value is not None and rows is None:
        # A grouped figure that answers a number carries the rows behind it.
        return None
    return StoredFigure(
        None if value is None else float(value),
        count,
        str(held["hash"]),
        _find_rows(rows),
        _find_other_rows(other_rows),
        held.get("fillable") is True,
    )


def _is_number(held: object) -> TypeIs[float]:
    """A number this release can store and show: JSON holds no infinity, and a bool is an
    int to Python and not a number to the reader on the other side of the wire."""
    if not isinstance(held, (int, float)) or isinstance(held, bool):
        return False
    try:
        return isfinite(held)
    except OverflowError:
        # JSON carries an integer of any size, and `isfinite` raises on one no double
        # holds. A read outside the figure guard must answer "nothing stored", not raise.
        return False


@dataclass(frozen=True)
class FigureRow:
    """One row of a grouped figure. ``key`` is None for the components the key reads
    nothing from, which a reader draws as it draws an unnamed group."""

    key: str | None
    value: float


@dataclass(frozen=True)
class OtherRows:
    """What the row cap of decision 18 dropped: how many rows, and their total."""

    count: int
    value: float


@dataclass(frozen=True)
class StoredFigure:
    """One figure as the version's metadata holds it. ``value`` is None for a figure the
    write did not work out, which the hash still names."""

    value: float | None
    held_cells: int
    definition_hash: str
    rows: tuple[FigureRow, ...] | None = None
    """None for a scalar figure. A list, not an object: a row's key may be absent, and a
    JSON object's key cannot be null."""
    other_rows: OtherRows | None = None
    is_fillable: bool = False
    """Whether a later pass that reads more than this write did would answer it. True only
    where the write held no reader for a series or a measure the figure names, so the
    filling job must come back to it; False for a refusal no reader changes, such as an
    expression the version's own values refuse."""

    def serialize(self) -> str:
        held: dict[str, Any] = {
            "value": self.value,
            "held_cells": self.held_cells,
            "hash": self.definition_hash,
            # Null rather than absent on a scalar figure, as decision 12 of #2801 settles.
            "rows": None
            if self.rows is None
            else [{"key": row.key, "value": row.value} for row in self.rows],
        }
        if self.other_rows is not None:
            held["other_rows"] = {
                "count": self.other_rows.count,
                "value": self.other_rows.value,
            }
        if self.is_fillable:
            # Absent rather than false, so a figure a write answered keeps the shape every
            # release before this one wrote.
            held["fillable"] = True
        return json.dumps(held, allow_nan=False)


def _find_rows(held: object) -> tuple[FigureRow, ...] | None:
    if not isinstance(held, list):
        return None
    rows = []
    for row in held:
        if not isinstance(row, Mapping) or not _is_number(row.get("value")):
            return None
        key = row.get("key")
        if key is not None and not isinstance(key, str):
            return None
        rows.append(FigureRow(key, float(row["value"])))
    return tuple(rows)


def _find_other_rows(held: object) -> OtherRows | None:
    if not isinstance(held, Mapping):
        return None
    count, value = held.get("count"), held.get("value")
    if not isinstance(count, int) or isinstance(count, bool) or not _is_number(value):
        return None
    return OtherRows(count, float(value))


def list_outstanding_figures(
    metadata: Mapping[str, Any], framework_name: str, *, fills_results: bool
) -> list[Figure]:
    """Each figure of the framework that this write must work out.

    Decision 24 of #2801: an entry the metadata already holds under the same definition
    hash answers its figure, so nothing is worked out and nothing replaces it. A caller
    reads this before it reads the version's values, because a write with nothing
    outstanding must read none of them.
    """
    return [
        figure
        for figure in list_framework_figures(framework_name)
        if fills_results or not figure.is_result_figure
        if not _holds_figure_answer(metadata, figure)
    ]


def build_carried_figures(
    parent_metadata: Mapping[str, Any], framework_name: str, changed: ChangedInputs
) -> dict[str, str]:
    """The figure entries of ``parent_metadata`` that ``changed`` cannot have moved, for
    the document of the change to carry."""
    carried = {}
    for figure in list_framework_figures(framework_name):
        if not _holds_figure_value(parent_metadata, figure):
            continue
        inputs = find_figure_inputs(figure, framework_name)
        if inputs is None or inputs.is_moved_by(changed):
            continue
        key = build_figure_key(figure.name)
        carried[key] = str(parent_metadata[key])
    return carried


def _holds_figure_answer(metadata: Mapping[str, Any], figure: Figure) -> bool:
    """Whether the metadata already answers the figure, so this write keeps its entry.

    A marker left by a write that could not read the figure's inputs is not an answer: a
    write that can read them works it out instead of carrying the marker forward.
    """
    return _find_held_figure(metadata, figure) is not None


def _holds_figure_value(metadata: Mapping[str, Any], figure: Figure) -> bool:
    """Whether the metadata holds a number for the figure, which a child may carry.

    An entry that holds no number is a refusal of the version that wrote it, such as a
    reference naming nothing. The child may hold what that version refused, so it works
    the figure out rather than keeping the refusal for ever.
    """
    stored = _find_held_figure(metadata, figure)
    return stored is not None and stored.value is not None


def _find_held_figure(metadata: Mapping[str, Any], figure: Figure) -> StoredFigure | None:
    held = metadata.get(build_figure_key(figure.name))
    if not isinstance(held, str):
        return None
    stored = find_stored_figure(held, is_grouped=figure.is_grouped)
    if stored is None or stored.is_fillable:
        return None
    return stored if stored.definition_hash == figure.hash_definition() else None


__all__ = [
    "FigureRow",
    "OtherRows",
    "StoredFigure",
    "build_carried_figures",
    "build_figure_key",
    "find_stored_figure",
    "is_a_figure_key",
    "list_outstanding_figures",
]
