"""An object store held in a dict, so a test never touches a disk or a bucket.

The warehouse's suite and the solver's suite test against this, so neither imports an
object store adapter even in its own tests.
"""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import contextmanager

from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, SeekableBinaryStream, WritableBinaryStream

_SEPARATOR = "/"


class InMemoryObjectStore:
    def __init__(self) -> None:
        self._objects: dict[ObjectKey, bytes] = {}

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        try:
            return io.BytesIO(self._objects[key])
        except KeyError:
            raise ObjectNotFoundError(key) from None

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        stream = io.BytesIO()
        yield stream
        self._objects[key] = stream.getvalue()

    def exists(self, key: ObjectKey) -> bool:
        return key in self._objects

    def discard(self, key: ObjectKey) -> None:
        self._objects.pop(key, None)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        below = f"{prefix}{_SEPARATOR}"
        yield from sorted(key for key in self._objects if key == prefix or key.startswith(below))
