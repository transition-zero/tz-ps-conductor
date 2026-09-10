"""What every ObjectStore must do, run against each adapter.

The class name does not start with ``Test``, so pytest collects nothing here. An
adapter's suite subclasses it and overrides the ``objects`` fixture.
"""

from __future__ import annotations

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore, ObjectStoreFactory

DOCUMENT = ObjectKey("handover/job-7/1/network.json")

SERIES = ObjectKey("handover/job-7/1/series.parquet")

CONTENT = b"the bytes of one object"


def written(store: ObjectStore, content: bytes) -> None:
    with store.open_for_write() as stream:
        stream.write(content)


def read(store: ObjectStore) -> bytes:
    with store.open_for_read_seekable() as stream:
        return stream.read()


class ObjectStoreContract:
    @pytest.fixture()
    def objects(self) -> ObjectStoreFactory:
        raise NotImplementedError("override this fixture with the factory under test")

    def test_a_store_holds_the_key_it_was_built_for(self, objects: ObjectStoreFactory) -> None:
        assert objects.store_for(DOCUMENT).key == DOCUMENT

    def test_an_object_reads_back_byte_for_byte(self, objects: ObjectStoreFactory) -> None:
        store = objects.store_for(DOCUMENT)

        written(store, CONTENT)

        assert read(store) == CONTENT

    def test_two_stores_for_one_key_see_one_object(self, objects: ObjectStoreFactory) -> None:
        written(objects.store_for(DOCUMENT), CONTENT)

        assert read(objects.store_for(DOCUMENT)) == CONTENT

    def test_a_second_write_replaces_the_object(self, objects: ObjectStoreFactory) -> None:
        store = objects.store_for(DOCUMENT)
        written(store, CONTENT)

        written(store, b"shorter")

        assert read(store) == b"shorter"

    def test_a_read_of_an_absent_object_raises(self, objects: ObjectStoreFactory) -> None:
        with pytest.raises(ObjectNotFoundError):
            read(objects.store_for(DOCUMENT))

    def test_an_absent_object_is_reported_absent(self, objects: ObjectStoreFactory) -> None:
        assert objects.store_for(DOCUMENT).has_object() is False

    def test_a_written_object_is_reported_present(self, objects: ObjectStoreFactory) -> None:
        store = objects.store_for(DOCUMENT)

        written(store, CONTENT)

        assert store.has_object() is True

    def test_a_failed_write_leaves_no_object(self, objects: ObjectStoreFactory) -> None:
        store = objects.store_for(DOCUMENT)

        with pytest.raises(RuntimeError), store.open_for_write() as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert store.has_object() is False

    def test_a_failed_write_leaves_an_existing_object_alone(
        self, objects: ObjectStoreFactory
    ) -> None:
        store = objects.store_for(DOCUMENT)
        written(store, CONTENT)

        with pytest.raises(RuntimeError), store.open_for_write() as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert read(store) == CONTENT

    def test_a_read_stream_seeks_to_the_end_and_back(self, objects: ObjectStoreFactory) -> None:
        """A parquet file puts its footer last, so a reader seeks before it reads."""
        store = objects.store_for(SERIES)
        written(store, CONTENT)

        with store.open_for_read_seekable() as stream:
            stream.seek(-4, 2)
            footer = stream.read()
            stream.seek(0)
            head = stream.read(3)

        assert footer == CONTENT[-4:]
        assert head == CONTENT[:3]

    def test_delete_removes_the_object(self, objects: ObjectStoreFactory) -> None:
        store = objects.store_for(DOCUMENT)
        written(store, CONTENT)

        store.delete()

        assert store.has_object() is False

    def test_delete_of_an_absent_object_raises_nothing(self, objects: ObjectStoreFactory) -> None:
        objects.store_for(DOCUMENT).delete()

    def test_keys_under_matches_a_whole_segment(self, objects: ObjectStoreFactory) -> None:
        """`run/21` is not under `run/2`, however the two keys compare as text."""
        written(objects.store_for(ObjectKey("run/2/network.json")), CONTENT)
        written(objects.store_for(ObjectKey("run/21/network.json")), CONTENT)

        assert list(objects.keys_under(ObjectKey("run/2"))) == [ObjectKey("run/2/network.json")]

    def test_keys_under_returns_an_object_sitting_at_the_prefix(
        self, objects: ObjectStoreFactory
    ) -> None:
        written(objects.store_for(ObjectKey("run/2")), CONTENT)

        assert list(objects.keys_under(ObjectKey("run/2"))) == [ObjectKey("run/2")]

    def test_keys_under_returns_lexical_order(self, objects: ObjectStoreFactory) -> None:
        for key in ("run/1/c", "run/1/a", "run/1/b"):
            written(objects.store_for(ObjectKey(key)), CONTENT)

        assert list(objects.keys_under(ObjectKey("run/1"))) == [
            ObjectKey("run/1/a"),
            ObjectKey("run/1/b"),
            ObjectKey("run/1/c"),
        ]

    def test_keys_under_returns_object_keys(self, objects: ObjectStoreFactory) -> None:
        written(objects.store_for(DOCUMENT), CONTENT)

        found = objects.keys_under(ObjectKey("handover"))

        assert all(isinstance(each, ObjectKey) for each in found)

    def test_keys_under_an_empty_prefix_returns_nothing(self, objects: ObjectStoreFactory) -> None:
        written(objects.store_for(DOCUMENT), CONTENT)

        assert list(objects.keys_under(ObjectKey("nothing/here"))) == []
