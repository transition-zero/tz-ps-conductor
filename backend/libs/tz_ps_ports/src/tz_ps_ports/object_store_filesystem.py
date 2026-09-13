"""An fsspec filesystem over any ObjectStore, so DuckDB reads and writes through it.

DuckDB names an object by URL and resolves it through a registered fsspec filesystem,
so nothing is staged on local disk in either direction. One filesystem serves every
adapter, because it is written against the port and names no adapter.
"""

from __future__ import annotations

import io
from contextlib import AbstractContextManager
from datetime import UTC, datetime
from typing import Any

from fsspec import AbstractFileSystem
from tz_ps_models import ObjectKey

from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.streams import WritableBinaryStream

PROTOCOL = "objectstore"


class _WriteThroughStream(io.RawIOBase):
    """fsspec calls ``write`` on whatever ``_open`` answers, and ``open_for_write`` answers
    a context manager, so closing this is what commits the object."""

    def __init__(self, writing: AbstractContextManager[WritableBinaryStream]) -> None:
        self._writing = writing
        self._stream = writing.__enter__()

    def writable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        return self._stream.write(data)

    def seek(self, offset: int, whence: int = 0) -> int:
        return self._stream.seek(offset, whence)

    def tell(self) -> int:
        return self._stream.tell()

    def close(self) -> None:
        if not self.closed:
            self._writing.__exit__(None, None, None)
            super().close()


class ObjectStoreFileSystem(AbstractFileSystem):  # type: ignore[misc]
    """A write through this filesystem commits when the stream closes, whether or not the
    caller's work succeeded. It cannot hold ``ObjectStore.open_for_write``'s rule that a
    block which raises leaves the object unchanged: fsspec gives ``close`` no exception
    state, and DuckDB closes the handle from its own runtime with no Python exception in
    flight, so nothing here can tell a finished write from an abandoned one. A caller
    whose write raises must ``discard`` the key itself.
    """

    # fsspec ships no py.typed marker, so AbstractFileSystem types as Any here.
    protocol = PROTOCOL

    def __init__(self, object_store: ObjectStore, **settings: Any) -> None:
        super().__init__(**settings)
        self._object_store = object_store

    def _open(self, path: str, mode: str = "rb", **settings: Any) -> Any:
        key = ObjectKey(self._strip_protocol(path))
        if "w" in mode:
            return _WriteThroughStream(self._object_store.open_for_write(key))
        return self._object_store.open_for_read_seekable(key)

    def info(self, path: str, **settings: Any) -> dict[str, Any]:
        # No size on the port, so the seekable rule pays for itself a second time here.
        key = ObjectKey(self._strip_protocol(path))
        with self._object_store.open_for_read_seekable(key) as stream:
            return {"name": path, "size": stream.seek(0, 2), "type": "file"}

    def modified(self, path: str) -> datetime:
        # The port has no modification time, and DuckDB's file-content cache keys on
        # this: a fixed answer would let it serve stale bytes after an object is
        # overwritten, so every call reports "now" and nothing is ever cached as fresh.
        return datetime.now(UTC)
