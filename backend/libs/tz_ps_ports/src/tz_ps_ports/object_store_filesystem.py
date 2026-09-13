"""An fsspec filesystem over any ObjectStore, so DuckDB reads and writes through it.

DuckDB names an object by URL and resolves it through a registered fsspec filesystem,
so nothing is staged on local disk in either direction. One filesystem serves every
adapter, because it is written against the port and names no adapter.
"""

from __future__ import annotations

import io
from contextlib import AbstractContextManager
from datetime import UTC, datetime
from typing import Any, cast

from fsspec import AbstractFileSystem
from tz_ps_models import ObjectKey

from tz_ps_ports.errors import ObjectNotFoundError
from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.streams import WritableBinaryStream

PROTOCOL = "objectstore"

_WRITE_MODES = frozenset({"wb", "bw", "ab", "ba", "xb", "bx", "wb+", "ab+", "xb+"})

_SEGMENT = "/"

_FROM_THE_END = 2


class _WriteThroughStream(io.RawIOBase):
    """fsspec calls ``write`` on whatever ``_open`` answers, and ``open_for_write`` answers
    a context manager, so closing this is what commits the object.

    ``WritableBinaryStream`` promises no ``seek`` and no ``tell``, so the two casts below
    hold for the buffer an adapter gives out and not for the port.
    """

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
        return cast(io.IOBase, self._stream).seek(offset, whence)

    def tell(self) -> int:
        return cast(io.IOBase, self._stream).tell()

    def close(self) -> None:
        if not self.closed:
            try:
                self._writing.__exit__(None, None, None)
            finally:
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

    # fsspec's default keys an instance on its constructor arguments and holds a strong
    # reference to every store for the life of the process.
    cachable = False

    def __init__(self, object_store: ObjectStore, **settings: Any) -> None:
        super().__init__(**settings)
        self._object_store = object_store

    def _open(self, path: str, mode: str = "rb", **settings: Any) -> Any:
        key = ObjectKey(self._strip_protocol(path))
        if mode in _WRITE_MODES:
            return _WriteThroughStream(self._object_store.open_for_write(key))
        return self._object_store.open_for_read_seekable(key)

    def info(self, path: str, **settings: Any) -> dict[str, Any]:
        # No size on the port, so the seekable rule pays for itself a second time here.
        key = ObjectKey(self._strip_protocol(path))
        try:
            with self._object_store.open_for_read_seekable(key) as stream:
                return {"name": str(key), "size": stream.seek(0, _FROM_THE_END), "type": "file"}
        except ObjectNotFoundError:
            return self._directory_at(key)

    def _directory_at(self, key: ObjectKey) -> dict[str, Any]:
        """An object store holds no directory, so a key with objects under it is one.

        fsspec asks ``info`` before it globs, and it reads only an ``OSError`` as an
        absence, so a key with nothing under it must answer ``FileNotFoundError``.
        """
        if next(self._object_store.iterate_keys_under(key), None) is None:
            raise FileNotFoundError(str(key))
        return {"name": str(key), "size": None, "type": "directory"}

    def ls(self, path: str, detail: bool = True, **settings: Any) -> list[Any]:
        prefix = self._strip_protocol(path)
        children = sorted(self._children_of(ObjectKey(prefix)))
        if detail:
            return [{"name": name, "size": None, "type": kind} for name, kind in children]
        return [name for name, _ in children]

    def _children_of(self, prefix: ObjectKey) -> set[tuple[str, str]]:
        found: set[tuple[str, str]] = set()
        for key in self._object_store.iterate_keys_under(prefix):
            found.add(self._child_of(prefix, key))
        return found

    def _child_of(self, prefix: ObjectKey, key: ObjectKey) -> tuple[str, str]:
        below = key[len(prefix) + 1 :]
        if _SEGMENT not in below:
            return (str(key), "file")
        return (f"{prefix}{_SEGMENT}{below.split(_SEGMENT)[0]}", "directory")

    def modified(self, path: str) -> datetime:
        # The port has no modification time, and DuckDB's file-content cache keys on
        # this: a fixed answer would let it serve stale bytes after an object is
        # overwritten, so every call reports "now" and nothing is ever cached as fresh.
        return datetime.now(UTC)
