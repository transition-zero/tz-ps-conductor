"""What every ObjectStore must do, run against each adapter.

The class name does not start with ``Test``, so pytest collects nothing here. An
adapter's suite subclasses it and overrides the ``object_store_factory`` fixture.
"""

from __future__ import annotations

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore, ObjectStoreFactory

DOCUMENT = ObjectKey("handover/job-7/1/network.json")

SERIES = ObjectKey("handover/job-7/1/series.parquet")

CONTENT = b"the bytes of one object"


def write(store: ObjectStore, content: bytes) -> None:
    with store.open_for_write() as stream:
        stream.write(content)


def read(store: ObjectStore) -> bytes:
    with store.open_for_read_seekable() as stream:
        return stream.read()


class ObjectStoreContract:
    @pytest.fixture()
    def object_store_factory(self) -> ObjectStoreFactory:
        raise NotImplementedError("override this fixture with the factory under test")

    def test_a_store_holds_the_key_it_was_built_for(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        assert object_store_factory.build_store(DOCUMENT).key == DOCUMENT

    def test_an_object_reads_back_byte_for_byte(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        store = object_store_factory.build_store(DOCUMENT)

        write(store, CONTENT)

        assert read(store) == CONTENT

    def test_two_stores_for_one_key_see_one_object(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        write(object_store_factory.build_store(DOCUMENT), CONTENT)

        assert read(object_store_factory.build_store(DOCUMENT)) == CONTENT

    def test_a_second_write_replaces_the_object(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        store = object_store_factory.build_store(DOCUMENT)
        write(store, CONTENT)

        write(store, b"shorter")

        assert read(store) == b"shorter"

    def test_a_read_of_an_absent_object_raises(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        with pytest.raises(ObjectNotFoundError):
            read(object_store_factory.build_store(DOCUMENT))

    def test_an_absent_object_is_reported_absent(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        assert object_store_factory.build_store(DOCUMENT).exists() is False

    def test_a_written_object_is_reported_present(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        store = object_store_factory.build_store(DOCUMENT)

        write(store, CONTENT)

        assert store.exists() is True

    def test_a_failed_write_leaves_no_object(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        store = object_store_factory.build_store(DOCUMENT)

        with pytest.raises(RuntimeError), store.open_for_write() as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert store.exists() is False

    def test_a_failed_write_leaves_an_existing_object_alone(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        store = object_store_factory.build_store(DOCUMENT)
        write(store, CONTENT)

        with pytest.raises(RuntimeError), store.open_for_write() as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert read(store) == CONTENT

    def test_a_read_stream_seeks_to_the_end_and_back(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        """A parquet file puts its footer last, so a reader seeks before it reads."""
        store = object_store_factory.build_store(SERIES)
        write(store, CONTENT)

        with store.open_for_read_seekable() as stream:
            stream.seek(-4, 2)
            footer = stream.read()
            stream.seek(0)
            head = stream.read(3)

        assert footer == CONTENT[-4:]
        assert head == CONTENT[:3]

    def test_discard_removes_the_object(self, object_store_factory: ObjectStoreFactory) -> None:
        store = object_store_factory.build_store(DOCUMENT)
        write(store, CONTENT)

        store.discard()

        assert store.exists() is False

    def test_discard_of_an_absent_object_raises_nothing(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        object_store_factory.build_store(DOCUMENT).discard()

    def test_iterate_keys_under_matches_a_whole_segment(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        """`run/21` is not under `run/2`, however the two keys compare as text."""
        write(object_store_factory.build_store(ObjectKey("run/2/network.json")), CONTENT)
        write(object_store_factory.build_store(ObjectKey("run/21/network.json")), CONTENT)

        found = object_store_factory.iterate_keys_under(ObjectKey("run/2"))

        assert list(found) == [ObjectKey("run/2/network.json")]

    def test_iterate_keys_under_returns_an_object_sitting_at_the_prefix(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        write(object_store_factory.build_store(ObjectKey("run/2")), CONTENT)

        found = object_store_factory.iterate_keys_under(ObjectKey("run/2"))

        assert list(found) == [ObjectKey("run/2")]

    def test_iterate_keys_under_returns_lexical_order(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        for key in ("run/1/c", "run/1/a", "run/1/b"):
            write(object_store_factory.build_store(ObjectKey(key)), CONTENT)

        found = object_store_factory.iterate_keys_under(ObjectKey("run/1"))

        assert list(found) == [
            ObjectKey("run/1/a"),
            ObjectKey("run/1/b"),
            ObjectKey("run/1/c"),
        ]

    def test_iterate_keys_under_returns_object_keys(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        write(object_store_factory.build_store(DOCUMENT), CONTENT)

        found = object_store_factory.iterate_keys_under(ObjectKey("handover"))

        assert all(isinstance(each, ObjectKey) for each in found)

    def test_iterate_keys_under_an_empty_prefix_returns_nothing(
        self, object_store_factory: ObjectStoreFactory
    ) -> None:
        write(object_store_factory.build_store(DOCUMENT), CONTENT)

        found = object_store_factory.iterate_keys_under(ObjectKey("nothing/here"))

        assert list(found) == []
