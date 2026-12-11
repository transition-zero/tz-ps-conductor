from __future__ import annotations

import re
from collections.abc import Callable, Collection, Sequence
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field
from tz_ps_models import ExtendedFloat
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

from tz_ps_http.mcp.errors import SeriesCsvError
from tz_ps_http.mcp.time_axis import normalise_cell, read_csv_rows

_NUMBER = re.compile(r"^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$")
_NAMED_COLUMNS = 10


class SeriesCsv(BaseModel):
    """One attribute's series read from a CSV file in the import folder, as export_series
    writes one: a first column of the network's timestep labels, in its order, then a
    column of values for each component, headed by the component's name, with or
    without the attribute's unit in square brackets after it. ``path`` is a name relative
    to that folder, or an absolute path inside it.

    ``component_names`` omitted writes every column that holds a value, and a column
    with no value writes nothing.
    """

    model_config = ConfigDict(extra="forbid")

    path: str
    type: str
    attribute: str
    component_names: Annotated[list[str], Field(min_length=1)] | None = None


def read_series_csv(
    file: Path,
    labels: Sequence[str],
    component_names: Sequence[str] | None,
    unit: str | None,
    *,
    list_held_names: Callable[[list[str]], Collection[str]],
) -> dict[str, list[ExtendedFloat]]:
    """Each component's values, by name. Raises SeriesCsvError unless the first column
    holds ``labels``, so a file made for another time axis writes nothing. A header
    loses a bracketed suffix only when it is ``unit``, because a component's name can
    end in brackets of its own. ``list_held_names`` answers which of the names it is
    given the network holds."""
    rows = read_csv_rows(file)
    if len(rows) < 2:
        raise SeriesCsvError("The file holds no values.")
    (_, header), body = rows[0], rows[1:]
    _validate_labels(body, labels)
    columns = _build_columns_by_name(header, unit)
    if component_names is None:
        _validate_one_owner_for_each_header(header, columns, unit, list_held_names)
    else:
        columns = _get_requested_columns(header, columns, component_names)
    series: dict[str, list[ExtendedFloat]] = {}
    for name, index in columns.items():
        values = _parse_column(body, index, name)
        if values is not None:
            series[name] = values
    if not series:
        raise SeriesCsvError("The file holds no values.")
    return series


def _validate_labels(body: Sequence[tuple[int, list[str]]], labels: Sequence[str]) -> None:
    if len(body) != len(labels):
        raise SeriesCsvError(
            f"The file holds {len(body)} rows of values, and the network holds "
            f"{len(labels)} timesteps."
        )
    for (number, cells), label in zip(body, labels, strict=True):
        cell = cells[0] if cells else ""
        held = normalise_cell(cell.strip())
        if label not in (held, normalise_cell(cell)):
            raise SeriesCsvError(
                f"Row {number} holds the label {held!r}, and the network's timestep there "
                f"is {label!r}."
            )


def _build_columns_by_name(header: Sequence[str], unit: str | None) -> dict[str, int]:
    suffix = f"[{unit}]" if unit is not None else None
    columns: dict[str, int] = {}
    for index, cell in enumerate(header[1:], start=1):
        text = normalise_cell(cell.strip())
        name = text
        if suffix is not None and text.endswith(suffix):
            name = text.removesuffix(suffix).rstrip()
        if name in columns:
            raise SeriesCsvError(f"The file holds more than one column for {name!r}.")
        if name:
            columns[name] = index
    return columns


def _validate_one_owner_for_each_header(
    header: Sequence[str],
    columns: dict[str, int],
    unit: str | None,
    list_held_names: Callable[[list[str]], Collection[str]],
) -> None:
    """A header that lost the unit, and is as written the name of a held component no
    other header names, can hold either component's values."""
    stripped = {
        written: name
        for name, index in columns.items()
        if (written := normalise_cell(header[index].strip())) != name and written not in columns
    }
    if not stripped:
        return
    held = set(list_held_names([*stripped, *stripped.values()]))
    for written, name in stripped.items():
        if written in held and name in held:
            raise SeriesCsvError(
                f"The column {written!r} can hold the values of {written!r} or {name!r}. "
                f"Head it {f'{written} [{unit}]'!r} for {written!r}, or {name!r} for {name!r}."
            )


def _get_requested_columns(
    header: Sequence[str], columns: dict[str, int], component_names: Sequence[str]
) -> dict[str, int]:
    """Prefer the exported column for each requested name, then try its bare header."""
    written = {normalise_cell(cell.strip()): index for index, cell in enumerate(header[1:], 1)}
    selected: dict[str, int] = {}
    owners: dict[int, str] = {}
    for name in component_names:
        index = columns.get(name, written.get(name))
        if index is None:
            raise SeriesCsvError(
                f"The file holds no column for {name!r}; its first columns are "
                f"{', '.join(list(columns)[:_NAMED_COLUMNS]) or 'none'}."
            )
        if (owner := owners.setdefault(index, name)) != name:
            raise SeriesCsvError(
                f"The column {header[index].strip()!r} is the one column for {owner!r} and "
                f"{name!r}. Give each component a column of its own."
            )
        selected[name] = index
    return selected


def _parse_column(
    body: Sequence[tuple[int, list[str]]], index: int, name: str
) -> list[ExtendedFloat] | None:
    """None for a column with no value in any row."""
    cells = [(number, row[index].strip() if index < len(row) else "") for number, row in body]
    if all(not cell for _, cell in cells):
        return None
    values: list[ExtendedFloat] = []
    for number, cell in cells:
        if cell in NON_FINITE_BY_SPELLING:
            values.append(cell)  # type: ignore[arg-type]
        elif _NUMBER.match(cell):
            values.append(float(cell))
        else:
            raise SeriesCsvError(f"Row {number} holds no number in column {name!r}.")
    return values
