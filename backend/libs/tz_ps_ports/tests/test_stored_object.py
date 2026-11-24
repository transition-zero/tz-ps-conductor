"""A stored object addresses one object and gives out no key."""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import (
    ObjectStore,
    SeekableBinaryStream,
    StoredObject,
    WritableBinaryStream,
)

SERIES_KEY = ObjectKey("upload/91f3/series.parquet")


class _Store:
    """A stub, because tz_ps_testing depends on tz_ps_runner, which depends on this."""

    def __init__(self) -> None:
        self._objects: dict[ObjectKey, bytes] = {}

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        return io.BytesIO(self._objects[key])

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
        return iter(())


def _build_stored_object(store: ObjectStore) -> StoredObject:
    return StoredObject(store, SERIES_KEY)


@pytest.mark.inspects_code
def test_a_stored_object_gives_out_no_key() -> None:
    stored = _build_stored_object(_Store())

    public = {name for name in dir(stored) if not name.startswith("_")}

    assert public == {"open_for_read", "open_for_write", "is_stored", "discard"}


def test_a_stored_object_is_stored_once_it_is_written() -> None:
    # Arrange
    store = _Store()
    stored = _build_stored_object(store)
    before = stored.is_stored()

    # Act
    with stored.open_for_write() as stream:
        stream.write(b"rows")

    # Assert
    assert (before, stored.is_stored()) == (False, True)
