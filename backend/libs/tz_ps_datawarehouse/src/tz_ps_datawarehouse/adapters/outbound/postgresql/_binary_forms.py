"""The binary forms PostgreSQL sends and receives: a ``float8[]`` as ``array_send`` gives it,
and the rows of a binary ``COPY``. numpy builds and parses each array, so no number
becomes a Python object."""

from __future__ import annotations

import struct
from collections.abc import Iterator

import numpy as np
import numpy.typing as npt
from tz_ps_models import FloatArray

FLOAT8_OID = 701
"""PostgreSQL's type id for ``double precision``."""

_ITEM = np.dtype([("length", ">i4"), ("value", ">f8")])
"""One element of an array: its byte count, then the number, both big-endian."""

_NUMBER_LENGTH = 8

_EMPTY_HEADER = struct.Struct(">iii")
"""The dimension count, the flag for a NULL element and the element type."""

_HEADER = struct.Struct(">iiiii")
"""As ``_EMPTY_HEADER``, then the one dimension's length and its lower bound."""

COPY_HEADER = b"PGCOPY\n\xff\r\n\x00" + struct.pack(">ii", 0, 0)
"""The signature, then no flags and no header extension."""

COPY_TRAILER = struct.pack(">h", -1)

_FIELD_COUNT = struct.Struct(">h")
_LENGTH = struct.Struct(">i")
_BIGINT = struct.Struct(">q")
_INTEGER = struct.Struct(">i")


class UnreadableArrayError(ValueError):
    """Bytes that are not a ``float8[]`` of one dimension without a NULL."""


def parse_float8_array(data: bytes) -> npt.NDArray[np.float64]:
    """A read-only, big-endian view of the numbers in ``data``, with no copy."""
    if len(data) < _EMPTY_HEADER.size:
        raise UnreadableArrayError(f"an array of {len(data)} bytes holds no header")
    dimensions, has_null, element_type = _EMPTY_HEADER.unpack_from(data)
    if has_null or element_type != FLOAT8_OID:
        raise UnreadableArrayError(f"an array of type {element_type} that may hold a NULL")
    if dimensions == 0:
        return np.empty(0, dtype=np.float64)
    if dimensions != 1 or len(data) < _HEADER.size:
        raise UnreadableArrayError(f"an array of {dimensions} dimensions")
    count = _HEADER.unpack_from(data)[3]
    if len(data) != calculate_float8_array_size(count):
        raise UnreadableArrayError(f"an array of {count} numbers in {len(data)} bytes")
    items = np.frombuffer(data, dtype=_ITEM, count=count, offset=_HEADER.size)
    if (items["length"] != _NUMBER_LENGTH).any():
        raise UnreadableArrayError("an array whose element is not 8 bytes long")
    return items["value"]


def calculate_float8_array_size(count: int) -> int:
    if count == 0:
        return _EMPTY_HEADER.size
    return _HEADER.size + count * _ITEM.itemsize


def iterate_float8_array_parts(values: FloatArray, part_count: int) -> Iterator[bytes]:
    """``values`` as the bytes of one array, in parts of at most ``part_count`` numbers, so a
    long series is never held whole as bytes."""
    if values.size == 0:
        yield _EMPTY_HEADER.pack(0, 0, FLOAT8_OID)
        return
    yield _HEADER.pack(1, 0, FLOAT8_OID, values.size, 1)
    for low in range(0, values.size, part_count):
        piece = values[low : low + part_count]
        items = np.empty(piece.size, dtype=_ITEM)
        items["length"] = _NUMBER_LENGTH
        items["value"] = piece
        yield items.tobytes()


def serialize_field_count(count: int) -> bytes:
    return _FIELD_COUNT.pack(count)


def serialize_bigint_field(value: int) -> bytes:
    return _LENGTH.pack(_BIGINT.size) + _BIGINT.pack(value)


def serialize_integer_field(value: int) -> bytes:
    return _LENGTH.pack(_INTEGER.size) + _INTEGER.pack(value)


def serialize_text_field(value: str) -> bytes:
    encoded = value.encode("utf-8")
    return _LENGTH.pack(len(encoded)) + encoded


def serialize_boolean_field(value: bool) -> bytes:
    return _LENGTH.pack(1) + (b"\x01" if value else b"\x00")


def serialize_field_length(length: int) -> bytes:
    """For a field whose bytes follow in parts."""
    return _LENGTH.pack(length)
