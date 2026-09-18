"""ObjectNotFoundError — what an adapter raises, and what survives a rebuild."""

from __future__ import annotations

import io
import pickle
from collections.abc import Iterator
from contextlib import AbstractContextManager

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore, SeekableBinaryStream, WritableBinaryStream

KEY = ObjectKey("handover/job-7/1/series.parquet")


def test_the_message_names_the_key() -> None:
    assert str(ObjectNotFoundError(KEY)) == "no object at 'handover/job-7/1/series.parquet'"


def test_the_key_is_readable_on_the_error() -> None:
    assert ObjectNotFoundError(KEY).key == KEY


def test_it_rebuilds_from_its_args() -> None:
    rebuilt = pickle.loads(pickle.dumps(ObjectNotFoundError(KEY)))

    assert isinstance(rebuilt.key, ObjectKey)
    assert rebuilt.key == KEY


def test_it_refuses_a_key_that_is_not_one() -> None:
    with pytest.raises(ValueError):
        ObjectNotFoundError(ObjectKey("/absolute"))


def test_the_store_is_structural_and_needs_no_base_class() -> None:
    """An adapter satisfies the port by shape, so no adapter imports it to subclass it."""

    class Adapter:
        def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
            return io.BytesIO(b"x")

        def open_for_write(self, key: ObjectKey) -> AbstractContextManager[WritableBinaryStream]:
            raise NotImplementedError

        def exists(self, key: ObjectKey) -> bool:
            return False

        def discard(self, key: ObjectKey) -> None:
            return None

        def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
            return iter(())

    store: ObjectStore = Adapter()

    assert store.open_for_read_seekable(KEY).read() == b"x"


def test_the_factory_is_gone() -> None:
    """One store serves a whole namespace, so nothing turns a key into a store."""
    import tz_ps_ports

    assert not hasattr(tz_ps_ports, "ObjectStoreFactory")
