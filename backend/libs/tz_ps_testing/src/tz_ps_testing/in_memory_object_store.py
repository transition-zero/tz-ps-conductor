"""An object store held in a dict, so a test never touches a disk or a bucket.

Stack positions 4 to 7 test against this rather than against ``tz_ps_objectstore``,
which is what keeps the warehouse and the solver from an import of an adapter even in
their own suites.
"""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import contextmanager
from typing import BinaryIO

from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

_SEPARATOR = "/"


class InMemoryObjectStoreFactory:
    def __init__(self) -> None:
        self._objects: dict[ObjectKey, bytes] = {}

    def build_store(self, key: ObjectKey) -> ObjectStore:
        return InMemoryObjectStore(key, self._objects)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        below = f"{prefix}{_SEPARATOR}"
        yield from sorted(key for key in self._objects if key == prefix or key.startswith(below))


class InMemoryObjectStore:
    def __init__(self, key: ObjectKey, objects: dict[ObjectKey, bytes]) -> None:
        self.key = key
        self._objects = objects

    def open_for_read_seekable(self) -> BinaryIO:
        try:
            return io.BytesIO(self._objects[self.key])
        except KeyError:
            raise ObjectNotFoundError(self.key) from None

    @contextmanager
    def open_for_write(self) -> Iterator[BinaryIO]:
        stream = io.BytesIO()
        yield stream
        self._objects[self.key] = stream.getvalue()

    def exists(self) -> bool:
        return self.key in self._objects

    def discard(self) -> None:
        self._objects.pop(self.key, None)
