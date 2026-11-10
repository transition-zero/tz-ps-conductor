"""One object in an object store, reached through its holder and never through its key."""

from __future__ import annotations

from contextlib import AbstractContextManager

from tz_ps_models import ObjectKey

from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.streams import SeekableBinaryStream, WritableBinaryStream


class StoredObject:
    def __init__(self, object_store: ObjectStore, key: ObjectKey) -> None:
        self._object_store = object_store
        self._key = key

    def open_for_read(self) -> SeekableBinaryStream:
        return self._object_store.open_for_read_seekable(self._key)

    def open_for_write(self) -> AbstractContextManager[WritableBinaryStream]:
        return self._object_store.open_for_write(self._key)

    def is_stored(self) -> bool:
        return self._object_store.exists(self._key)

    def discard(self) -> None:
        self._object_store.discard(self._key)
