from __future__ import annotations

import re
from collections.abc import Sequence
from pathlib import Path

from pydantic import BaseModel, ConfigDict
from tz_ps_models import ExtendedFloat
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

from tz_ps_http.mcp.errors import SeriesCsvError
from tz_ps_http.mcp.time_axis import normalise_cell, read_csv_rows

_UNIT_SUFFIX = re.compile(r"^(.*?)\s*\[([^\]]*)\]$")
"""As ``UNIT_SUFFIX`` in ``frontend/src/features/series/csv.ts``."""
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
    component_names: list[str] | None = None


def read_series_csv(
    file: Path, labels: Sequence[str], component_names: Sequence[str] | None, unit: str | None
) -> dict[str, list[ExtendedFloat]]:
    """Each component's values, by name. Raises SeriesCsvError unless the first column
    holds ``labels``, so a file made for another time axis writes nothing. A header
    loses a bracketed suffix only when it is ``unit``, because a component's name can
    end in brackets of its own."""
    rows = read_csv_rows(file)
    if len(rows) < 2:
        raise SeriesCsvError("The file holds no values.")
    (_, header), body = rows[0], rows[1:]
    _validate_labels(body, labels)
    columns = _build_columns_by_name(header, unit)
    if component_names is not None:
        columns = _select_columns(header, columns, component_names)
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
    columns: dict[str, int] = {}
    for index, cell in enumerate(header[1:], start=1):
        text = normalise_cell(cell.strip())
        named = _UNIT_SUFFIX.match(text)
        name = named.group(1) if named is not None and named.group(2) == unit else text
        if name in columns:
            raise SeriesCsvError(f"The file holds more than one column for {name!r}.")
        if name:
            columns[name] = index
    return columns


def _select_columns(
    header: Sequence[str], columns: dict[str, int], component_names: Sequence[str]
) -> dict[str, int]:
    """A header that is a requested name as written is that component's, so a component
    named ``solar [MW]`` keeps a bare header of its own name."""
    written = {normalise_cell(cell.strip()): index for index, cell in enumerate(header[1:], 1)}
    selected: dict[str, int] = {}
    for name in component_names:
        index = columns.get(name, written.get(name))
        if index is None:
            raise SeriesCsvError(
                f"The file holds no column for {name!r}; its first columns are "
                f"{', '.join(list(columns)[:_NAMED_COLUMNS]) or 'none'}."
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
