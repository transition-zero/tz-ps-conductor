"""Series value rows as numpy arrays: read by row id in parts, compared, and written through
a binary ``COPY``. Each number crosses as bytes, so none becomes a Python object, and the
work on the bytes runs in a worker thread, off the warehouse's event loop."""

from __future__ import annotations

import asyncio
import math
from collections.abc import AsyncIterator, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, NamedTuple

import numpy as np
import numpy.typing as npt
from sqlalchemy import (
    BigInteger,
    Float,
    LargeBinary,
    Row,
    Select,
    any_,
    func,
    literal,
    null,
    select,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import FloatArray, SeriesIdentity

from tz_ps_datawarehouse.adapters.outbound._series_view import PART_VALUE_COUNT
from tz_ps_datawarehouse.adapters.outbound.postgresql._binary_forms import (
    COPY_HEADER,
    COPY_TRAILER,
    UnreadableArrayError,
    calculate_float8_array_size,
    iterate_float8_array_parts,
    parse_float8_array,
    serialize_bigint_field,
    serialize_boolean_field,
    serialize_field_count,
    serialize_field_length,
    serialize_integer_field,
    serialize_text_field,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import VALUE
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import SERIES, ValueKey, is_output

SERIES_BYTES = "series_bytes"
"""The label of a series' numbers in their binary form, which ``answered_numbers`` watches."""

_COPY_CHUNK_BYTES = 1 << 20

_COPIED_COLUMNS = (
    "network_id",
    "component_type",
    "component_name",
    "attribute",
    "is_unmapped",
    "is_output",
    "value_kind",
    "values",
    "length",
    "added_in",
)
"""The order of the fields in each row a binary ``COPY`` sends."""


class SeriesInVersion(NamedTuple):
    """A stored series row, named without its numbers."""

    key: ValueKey
    row_id: int
    length: int

    @property
    def identity(self) -> SeriesIdentity:
        return SeriesIdentity(self.key.component_type, self.key.component_name, self.key.attribute)


def build_series_in_version(row: Row[Any]) -> SeriesInVersion:
    """``row`` is a row of ``build_values_in_version_without_series_query``."""
    key = ValueKey(row.component_type, row.component_name, row.attribute, row.is_unmapped)
    return SeriesInVersion(key, row.row_id, row.length)


SeriesBytes = list[tuple[SeriesInVersion, bytes]]


def list_parts(held: Iterable[SeriesInVersion]) -> list[list[SeriesInVersion]]:
    """``held`` in parts of about ``PART_VALUE_COUNT`` numbers, so a read holds one part's
    bytes at a time. A series longer than that makes a part of its own."""
    parts: list[list[SeriesInVersion]] = []
    count = 0
    for series in held:
        if not parts or count + series.length > PART_VALUE_COUNT:
            parts.append([])
            count = 0
        parts[-1].append(series)
        count += series.length
    return parts


async def read_series_part(
    connection: AsyncConnection, part: Sequence[SeriesInVersion]
) -> SeriesBytes:
    """The numbers of each series of ``part`` as ``array_send`` gives them. A row deleted
    meanwhile is left out."""
    by_row_id = {series.row_id: series for series in part}
    found = await connection.execute(_build_series_bytes_query(list(by_row_id)))
    return [(by_row_id[row_id], data) for row_id, data in found]


def parse_series_part(found: SeriesBytes) -> dict[SeriesIdentity, npt.NDArray[np.float64]]:
    """A big-endian view of each series' numbers, with no copy. Raises UnreadableArrayError
    for bytes that are not a ``float8[]`` of the row's length."""
    parsed = {}
    for series, data in found:
        numbers = parse_float8_array(data)
        if numbers.size != series.length:
            raise UnreadableArrayError(
                f"series {series.identity} holds {numbers.size} numbers, and its row says "
                f"{series.length}"
            )
        parsed[series.identity] = numbers
    return parsed


def _build_series_bytes_query(row_ids: list[int]) -> Select[Any]:
    # A parquet from another writer can store a NULL, and the parse refuses an array that holds one.
    without_nulls = func.array_replace(VALUE.c["values"], null(), literal(math.nan, Float(53)))
    series_bytes = func.array_send(without_nulls, type_=LargeBinary)
    return select(VALUE.c.row_id, series_bytes.label(SERIES_BYTES)).where(
        VALUE.c.row_id == any_(literal(row_ids, ARRAY(BigInteger)))
    )


async def list_unchanged_series(
    connection: AsyncConnection,
    held: Iterable[SeriesInVersion],
    incoming: Mapping[ValueKey, FloatArray],
) -> frozenset[ValueKey]:
    """Each key of ``held`` whose numbers ``incoming`` holds unchanged, where NaN equals NaN
    and -0.0 equals 0.0. Only a series of the same length is read."""
    comparable = [
        series
        for series in held
        if series.key in incoming and incoming[series.key].size == series.length
    ]
    unchanged = {series.key for series in comparable if series.length == 0}
    for part in list_parts(series for series in comparable if series.length):
        found = await read_series_part(connection, part)
        unchanged |= await asyncio.to_thread(_list_unchanged_in_part, found, incoming)
    return frozenset(unchanged)


def _list_unchanged_in_part(
    found: SeriesBytes, incoming: Mapping[ValueKey, FloatArray]
) -> set[ValueKey]:
    return {
        series.key
        for series, data in found
        if np.array_equal(incoming[series.key], parse_float8_array(data), equal_nan=True)
    }


class _IncomingRow(NamedTuple):
    key: ValueKey
    is_output: bool
    values: FloatArray


@dataclass(frozen=True)
class IncomingSeries:
    """Series rows a version adds from a model's own arrays, through a binary ``COPY`` in the
    save's transaction."""

    rows: tuple[_IncomingRow, ...]

    @classmethod
    def build(cls, framework_name: str, arrays: Mapping[ValueKey, FloatArray]) -> IncomingSeries:
        return cls(
            tuple(
                _IncomingRow(key, is_output(framework_name, key), values)
                for key, values in arrays.items()
            )
        )

    @property
    def count(self) -> int:
        return len(self.rows)

    async def write(
        self, connection: AsyncConnection, network_id: int, version_number: int
    ) -> None:
        if not self.rows:
            return
        driver = await get_transaction_driver(connection)
        chunks = _iterate_copy_chunks(self.rows, network_id, version_number)
        await driver.copy_to_table(
            VALUE.name,
            source=_iterate_in_a_worker_thread(chunks),
            columns=list(_COPIED_COLUMNS),
            format="binary",
        )


async def get_transaction_driver(connection: AsyncConnection) -> Any:
    """The asyncpg connection under ``connection``, for a ``COPY``. Raises RuntimeError when no
    transaction is open, because a ``COPY`` outside the save's transaction commits on its own."""
    driver = (await connection.get_raw_connection()).driver_connection
    if driver is None or not driver.is_in_transaction():
        raise RuntimeError("a COPY outside the save's transaction would commit on its own")
    return driver


async def _iterate_in_a_worker_thread(chunks: Iterator[bytes]) -> AsyncIterator[bytes]:
    while (chunk := await asyncio.to_thread(next, chunks, None)) is not None:
        yield chunk


def _iterate_copy_chunks(
    rows: Sequence[_IncomingRow], network_id: int, version_number: int
) -> Iterator[bytes]:
    """The stream of one binary ``COPY``, in chunks of about ``_COPY_CHUNK_BYTES``."""
    buffer = bytearray(COPY_HEADER)
    for row in rows:
        for piece in _iterate_row_pieces(row, network_id, version_number):
            buffer += piece
            if len(buffer) >= _COPY_CHUNK_BYTES:
                yield bytes(buffer)
                buffer.clear()
    buffer += COPY_TRAILER
    yield bytes(buffer)


def _iterate_row_pieces(row: _IncomingRow, network_id: int, version_number: int) -> Iterator[bytes]:
    """One row's fields in the order of ``_COPIED_COLUMNS``."""
    yield b"".join(
        (
            serialize_field_count(len(_COPIED_COLUMNS)),
            serialize_bigint_field(network_id),
            serialize_text_field(row.key.component_type),
            serialize_text_field(row.key.component_name),
            serialize_text_field(row.key.attribute),
            serialize_boolean_field(row.key.is_unmapped),
            serialize_boolean_field(row.is_output),
            serialize_text_field(SERIES),
            serialize_field_length(calculate_float8_array_size(row.values.size)),
        )
    )
    yield from iterate_float8_array_parts(row.values, PART_VALUE_COUNT)
    yield serialize_integer_field(row.values.size) + serialize_integer_field(version_number)
