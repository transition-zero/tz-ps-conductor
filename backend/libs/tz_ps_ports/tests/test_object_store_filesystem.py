"""The fsspec bridge commits on close, which the port's own write path does not."""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from types import TracebackType

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectStore, SeekableBinaryStream, WritableBinaryStream
from tz_ps_ports.object_store_filesystem import ObjectStoreFileSystem

KEY = ObjectKey("run/1/series.parquet")


@contextmanager
def _writing(objects: dict[ObjectKey, bytes], key: ObjectKey) -> Iterator[WritableBinaryStream]:
    stream = io.BytesIO()
    yield stream
    objects[key] = stream.getvalue()


class _Store:
    """A stub, because tz_ps_ports declares no dev dependency on tz_ps_testing."""

    def __init__(self) -> None:
        self._objects: dict[ObjectKey, bytes] = {}

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        return io.BytesIO(self._objects[key])

    def open_for_write(self, key: ObjectKey) -> AbstractContextManager[WritableBinaryStream]:
        return _writing(self._objects, key)

    def exists(self, key: ObjectKey) -> bool:
        return key in self._objects

    def discard(self, key: ObjectKey) -> None:
        self._objects.pop(key, None)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        below = f"{prefix}/"
        yield from sorted(key for key in self._objects if key == prefix or key.startswith(below))


class _CommitThatFails:
    """A class-based write, because a generator-based one exits a second time quietly."""

    def __init__(self) -> None:
        self.exits = 0

    def __enter__(self) -> WritableBinaryStream:
        return io.BytesIO()

    def __exit__(
        self,
        kind: type[BaseException] | None,
        value: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        self.exits += 1
        raise RuntimeError("the commit failed")


class _StoreWhoseCommitFails(_Store):
    def __init__(self) -> None:
        super().__init__()
        self.commit = _CommitThatFails()

    def open_for_write(self, key: ObjectKey) -> AbstractContextManager[WritableBinaryStream]:
        return self.commit


def _write(store: _Store, key: ObjectKey) -> None:
    with store.open_for_write(key) as stream:
        stream.write(b"PAR1")


def test_the_port_leaves_no_object_when_a_write_raises() -> None:
    store: ObjectStore = _Store()

    with pytest.raises(RuntimeError), store.open_for_write(KEY) as stream:
        stream.write(b"partial")
        raise RuntimeError("the solve died here")

    assert store.exists(KEY) is False


def test_the_bridge_commits_on_close_even_after_a_failure() -> None:
    """Pinned, not endorsed. A caller whose write raises must discard the key itself,
    because close carries no exception state and DuckDB closes from its own runtime."""
    store = _Store()

    writing = ObjectStoreFileSystem(store)._open(f"objectstore://{KEY}", mode="wb")
    writing.write(b"partial")
    writing.close()

    assert store.exists(KEY) is True


def test_a_commit_that_raises_still_closes_the_stream_once() -> None:
    """Without this, io.RawIOBase.__del__ commits a second time at collection."""
    store = _StoreWhoseCommitFails()
    writing = ObjectStoreFileSystem(store)._open(f"objectstore://{KEY}", mode="wb")
    writing.write(b"partial")

    with pytest.raises(RuntimeError):
        writing.close()
    writing.close()

    assert store.commit.exits == 1


def test_ls_names_a_directory_and_an_object() -> None:
    store = _Store()
    _write(store, ObjectKey("run/1/series.parquet"))
    _write(store, ObjectKey("run/topology.json"))

    found = ObjectStoreFileSystem(store).ls("objectstore://run")

    assert found == [
        {"name": "run/1", "size": None, "type": "directory"},
        {"name": "run/topology.json", "size": None, "type": "file"},
    ]
