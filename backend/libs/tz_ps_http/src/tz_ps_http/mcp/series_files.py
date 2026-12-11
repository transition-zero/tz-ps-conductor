from __future__ import annotations

import json
import math
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory

from pydantic import BaseModel, ConfigDict
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING

from tz_ps_http.mcp.errors import SeriesCsvError
from tz_ps_http.mcp.time_axis import normalise_cell, open_csv_rows

_UNIT_SUFFIX = re.compile(r"^(.*?)\s*\[[^\]]*\]$")
"""As ``UNIT_SUFFIX`` in ``frontend/src/features/series/csv.ts``."""
_JSON_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
_NAMED_COLUMNS = 10


class SeriesCsv(BaseModel):
    """One attribute's series read from a CSV file in the import folder, as export_series
    writes one: a first column of the network's timestep labels, in its order, then a
    column of values for each component, headed by the component's name, with or
    without a unit in square brackets after it. ``path`` is a name relative to that
    folder, or an absolute path inside it.

    ``component_names`` omitted writes every column that holds a value, and a column
    with no value writes nothing.
    """

    model_config = ConfigDict(extra="forbid")

    path: str
    type: str
    attribute: str
    component_names: list[str] | None = None


_BATCH_BYTES = 4 * 1024 * 1024


@dataclass
class _Column:
    index: int
    name: str
    path: Path
    chunk: bytearray = field(default_factory=bytearray)
    first_empty: int | None = None
    has_values: bool = False

    def append(self, row: int, cell: str) -> int:
        if not cell:
            if self.first_empty is None:
                self.first_empty = row
            return 0
        if cell in NON_FINITE_BY_SPELLING:
            token = json.dumps(cell)
        elif _JSON_NUMBER.fullmatch(cell):
            token = cell
        elif _NUMBER.fullmatch(cell):
            if not cell.isascii():
                cell = "".join(str(int(c)) if c.isdecimal() else c for c in cell)
            # JSON requires a digit on each side of the point and no leading plus or zeros.
            mantissa, exponent, power = cell.lower().partition("e")
            sign = "-" if mantissa.startswith("-") else ""
            integer, point, fraction = mantissa.lstrip("+-").partition(".")
            token = sign + (integer.lstrip("0") or "0")
            if point:
                token += "." + (fraction or "0")
            token += exponent + power
        else:
            raise SeriesCsvError(f"Row {row} holds no number in column {self.name!r}.")
        # Only exponent notation and long literals can overflow a double.
        if ("e" in token.lower() or len(token) > 308) and not math.isfinite(float(token)):
            raise SeriesCsvError(
                f"Row {row} holds a number outside the double range in column {self.name!r}."
            )
        if self.has_values:
            self.chunk.extend(b",")
        self.has_values = True
        self.chunk.extend(token.encode())
        return len(token) + 1

    def write_chunk(self) -> None:
        if self.chunk:
            with self.path.open("ab") as target:
                target.write(self.chunk)
            self.chunk.clear()


def read_series_csv(
    file: Path,
    labels: Sequence[str],
    component_names: Sequence[str] | None,
    url_token: str,
    attribute: str,
    unit: str | None = None,
) -> Iterator[bytes]:
    """Transpose bounded batches to disk and stream the validated series patch."""
    with TemporaryDirectory() as folder, open_csv_rows(file) as (_, rows):
        header = next(rows, None)
        if header is None:
            raise SeriesCsvError("The file holds no values.")
        indices = _build_columns_by_name(header[1], component_names, unit)
        columns = [
            _Column(index, name, Path(folder) / str(index)) for name, index in indices.items()
        ]

        size = count = 0
        for number, cells in rows:
            if count < len(labels):
                label = labels[count]
                raw = cells[0] if cells else ""
                if (
                    raw != label
                    and normalise_cell(raw) != label
                    and normalise_cell(raw.strip()) != label
                ):
                    raise SeriesCsvError(
                        f"Row {number} holds the label {raw!r}, and the network's timestep "
                        f"there is {label!r}."
                    )
                for column in columns:
                    cell = cells[column.index].strip() if column.index < len(cells) else ""
                    size += column.append(number, cell)
                if size >= _BATCH_BYTES:
                    for column in columns:
                        column.write_chunk()
                    size = 0
            count += 1
        if count == 0:
            raise SeriesCsvError("The file holds no values.")
        if count != len(labels):
            raise SeriesCsvError(
                f"The file holds {count} rows of values, and the network holds "
                f"{len(labels)} timesteps."
            )
        kept = [column for column in columns if column.has_values]
        if not kept:
            raise SeriesCsvError("The file holds no values.")
        for column in kept:
            if column.first_empty is not None:
                raise SeriesCsvError(
                    f"Row {column.first_empty} holds no number in column {column.name!r}."
                )
            column.write_chunk()

        yield ("{" + json.dumps(url_token) + ":{" + json.dumps(attribute) + ":{").encode()
        for position, column in enumerate(kept):
            if position:
                yield b","
            yield (json.dumps(column.name) + ":[").encode()
            with column.path.open("rb") as source:
                while chunk := source.read(_BATCH_BYTES):
                    yield chunk
            yield b"]"
        yield b"}}}"


def _build_columns_by_name(
    header: Sequence[str], component_names: Sequence[str] | None, unit: str | None
) -> dict[str, int]:
    exact: dict[str, int] = {}
    aliases: dict[str, list[int]] = {}
    defaults = []
    for index, cell in enumerate(header[1:], start=1):
        text = normalise_cell(cell.strip())
        if not text:
            continue
        if text in exact:
            raise SeriesCsvError(f"The file holds more than one column for {text!r}.")
        exact[text] = index
        named = _UNIT_SUFFIX.fullmatch(text)
        if named is not None:
            aliases.setdefault(named.group(1), []).append(index)
        defaults.append(
            named.group(1) if named and unit is not None and text.endswith(f"[{unit}]") else text
        )
    if not component_names:
        if len(set(defaults)) != len(defaults):
            raise SeriesCsvError("The file holds more than one column for the same component.")
        return dict(zip(defaults, exact.values(), strict=True))

    selected = {}
    for name in dict.fromkeys(component_names):
        if name in exact:
            selected[name] = exact[name]
            continue
        matches = aliases.get(name, [])
        if not matches:
            raise SeriesCsvError(
                f"The file holds no column for {name!r}; its first columns are "
                f"{', '.join(list(exact)[:_NAMED_COLUMNS]) or 'none'}."
            )
        if len(matches) > 1:
            raise SeriesCsvError(f"The file holds more than one column for {name!r}.")
        selected[name] = matches[0]
    if len(set(selected.values())) != len(selected):
        raise SeriesCsvError("Two requested components name the same column.")
    return selected
