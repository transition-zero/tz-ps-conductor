from __future__ import annotations

import asyncio
import math
import struct

import numpy as np
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound.postgresql._binary_forms import (
    FLOAT8_OID,
    UnreadableArrayError,
    calculate_float8_array_size,
    iterate_float8_array_parts,
    parse_float8_array,
)

_NUMBERS = np.array([0.5, -0.0, math.nan, math.inf, -math.inf, 1e308])


def _serialize(values: np.ndarray, part_count: int = 1_000) -> bytes:
    return b"".join(iterate_float8_array_parts(values, part_count))


@pytest.mark.parametrize("part_count", [1, 4, 1_000])
def test_a_serialized_array_parses_back_to_its_numbers(part_count: int) -> None:
    # Act
    parsed = parse_float8_array(_serialize(_NUMBERS, part_count))

    # Assert
    assert np.array_equal(parsed, _NUMBERS, equal_nan=True)
    assert np.signbit(parsed[1])


def test_an_empty_array_parses_to_no_numbers() -> None:
    assert parse_float8_array(_serialize(np.empty(0))).size == 0


@pytest.mark.parametrize("count", [0, 1, 7])
def test_the_size_is_the_count_of_bytes_serialized(count: int) -> None:
    assert len(_serialize(np.zeros(count))) == calculate_float8_array_size(count)


def test_a_parsed_array_shares_the_bytes_it_was_read_from() -> None:
    data = _serialize(_NUMBERS)

    parsed = parse_float8_array(data)

    assert not parsed.flags.writeable
    assert not parsed.flags.owndata


@pytest.mark.parametrize(
    ("data", "reason"),
    [
        (b"\x00\x00", "no header"),
        (struct.pack(">iiiii", 1, 1, FLOAT8_OID, 0, 1), "may hold a NULL"),
        (struct.pack(">iiiii", 1, 0, 23, 0, 1), "of type 23"),
        (struct.pack(">iiiiiiii", 2, 0, FLOAT8_OID, 1, 1, 1, 1, 0), "of 2 dimensions"),
        (struct.pack(">iiiii", 1, 0, FLOAT8_OID, 2, 1) + struct.pack(">id", 8, 1.0), "in 32 bytes"),
        (struct.pack(">iiiii", 1, 0, FLOAT8_OID, 1, 1) + struct.pack(">iq", 4, 0), "not 8 bytes"),
    ],
    ids=["short", "null", "integer", "two-dimensions", "truncated", "element-length"],
)
def test_bytes_that_are_not_a_float8_array_are_refused(data: bytes, reason: str) -> None:
    with pytest.raises(UnreadableArrayError, match=reason):
        parse_float8_array(data)


def _read_array_send(url: str, values: np.ndarray) -> bytes:
    async def run() -> bytes:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                found = await connection.execute(
                    text("SELECT array_send(CAST(:numbers AS float8[]))"),
                    {"numbers": [float(number) for number in values]},
                )
                sent: bytes = found.scalar_one()
                return sent
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_postgresql_sends_an_array_as_this_module_writes_it(postgresql_url: str) -> None:
    # Act
    sent = _read_array_send(postgresql_url, _NUMBERS)

    # Assert
    assert sent == _serialize(_NUMBERS)
