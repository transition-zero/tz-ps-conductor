"""What every ObjectStore must do, run against each adapter.

The class name does not start with ``Test``, so pytest collects nothing here. An
adapter's suite subclasses it and overrides the ``object_store`` fixture.
"""

from __future__ import annotations

import duckdb
import pytest
from tz_ps_duckdb_filesystem import ObjectStoreFileSystem
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

DOCUMENT = ObjectKey("handover/job-7/1/topology.json")

SERIES = ObjectKey("handover/job-7/1/series.parquet")

CONTENT = b"the bytes of one object"


def write(store: ObjectStore, key: ObjectKey, content: bytes) -> None:
    with store.open_for_write(key) as stream:
        stream.write(content)


def read(store: ObjectStore, key: ObjectKey) -> bytes:
    with store.open_for_read_seekable(key) as stream:
        return stream.read()


class ObjectStoreContract:
    @pytest.fixture()
    def object_store(self) -> ObjectStore:
        raise NotImplementedError("override this fixture with the store under test")

    def test_an_object_reads_back_byte_for_byte(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)

        assert read(object_store, DOCUMENT) == CONTENT

    def test_one_store_holds_two_keys_apart(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)
        write(object_store, SERIES, b"different bytes")

        assert read(object_store, DOCUMENT) == CONTENT
        assert read(object_store, SERIES) == b"different bytes"

    def test_a_second_write_replaces_the_object(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)

        write(object_store, DOCUMENT, b"shorter")

        assert read(object_store, DOCUMENT) == b"shorter"

    def test_a_read_of_an_absent_object_raises(self, object_store: ObjectStore) -> None:
        with pytest.raises(ObjectNotFoundError):
            read(object_store, DOCUMENT)

    def test_an_absent_object_is_reported_absent(self, object_store: ObjectStore) -> None:
        assert object_store.exists(DOCUMENT) is False

    def test_a_written_object_is_reported_present(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)

        assert object_store.exists(DOCUMENT) is True

    def test_a_failed_write_leaves_no_object(self, object_store: ObjectStore) -> None:
        with pytest.raises(RuntimeError), object_store.open_for_write(DOCUMENT) as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert object_store.exists(DOCUMENT) is False

    def test_a_failed_write_leaves_an_existing_object_alone(
        self, object_store: ObjectStore
    ) -> None:
        write(object_store, DOCUMENT, CONTENT)

        with pytest.raises(RuntimeError), object_store.open_for_write(DOCUMENT) as stream:
            stream.write(b"half of it")
            raise RuntimeError("the solve died here")

        assert read(object_store, DOCUMENT) == CONTENT

    def test_a_read_stream_seeks_to_the_end_and_back(self, object_store: ObjectStore) -> None:
        """A parquet file puts its footer last, so a reader seeks before it reads."""
        write(object_store, SERIES, CONTENT)

        with object_store.open_for_read_seekable(SERIES) as stream:
            stream.seek(-4, 2)
            footer = stream.read()
            stream.seek(0)
            head = stream.read(3)

        assert footer == CONTENT[-4:]
        assert head == CONTENT[:3]

    def test_discard_removes_the_object(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)

        object_store.discard(DOCUMENT)

        assert object_store.exists(DOCUMENT) is False

    def test_discard_of_an_absent_object_raises_nothing(self, object_store: ObjectStore) -> None:
        object_store.discard(DOCUMENT)

    def test_iterate_keys_under_matches_a_whole_segment(self, object_store: ObjectStore) -> None:
        """`run/21` is not under `run/2`, however the two keys compare as text."""
        write(object_store, ObjectKey("run/2/topology.json"), CONTENT)
        write(object_store, ObjectKey("run/21/topology.json"), CONTENT)

        found = object_store.iterate_keys_under(ObjectKey("run/2"))

        assert list(found) == [ObjectKey("run/2/topology.json")]

    def test_iterate_keys_under_returns_an_object_sitting_at_the_prefix(
        self, object_store: ObjectStore
    ) -> None:
        write(object_store, ObjectKey("run/2"), CONTENT)

        found = object_store.iterate_keys_under(ObjectKey("run/2"))

        assert list(found) == [ObjectKey("run/2")]

    def test_iterate_keys_under_returns_lexical_order(self, object_store: ObjectStore) -> None:
        for key in ("run/1/c", "run/1/a", "run/1/b"):
            write(object_store, ObjectKey(key), CONTENT)

        found = object_store.iterate_keys_under(ObjectKey("run/1"))

        assert list(found) == [ObjectKey("run/1/a"), ObjectKey("run/1/b"), ObjectKey("run/1/c")]

    def test_iterate_keys_under_returns_object_keys(self, object_store: ObjectStore) -> None:
        write(object_store, DOCUMENT, CONTENT)

        found = object_store.iterate_keys_under(ObjectKey("handover"))

        assert all(isinstance(each, ObjectKey) for each in found)

    def test_iterate_keys_under_an_empty_prefix_returns_nothing(
        self, object_store: ObjectStore
    ) -> None:
        write(object_store, DOCUMENT, CONTENT)

        found = object_store.iterate_keys_under(ObjectKey("nothing/here"))

        assert list(found) == []

    def test_duckdb_writes_and_reads_a_parquet_object_through_the_store(
        self, object_store: ObjectStore
    ) -> None:
        """DuckDB reads through the stream and never through a path, so an adapter
        whose stream does not seek fails here rather than inside a solve."""
        connection = duckdb.connect()
        connection.register_filesystem(ObjectStoreFileSystem(object_store))
        connection.execute("CREATE TABLE t AS SELECT i AS timestep_index FROM range(200000) tbl(i)")

        connection.execute(f"COPY t TO 'objectstore://{SERIES}' (FORMAT parquet)")
        found = connection.execute(
            f"SELECT count(*) FROM read_parquet('objectstore://{SERIES}')"
        ).fetchone()

        assert found is not None
        assert found[0] == 200_000

    def test_duckdb_globs_parquet_objects_through_the_store(
        self, object_store: ObjectStore
    ) -> None:
        """A glob resolves through ``ls``, which fsspec leaves unimplemented."""
        connection = duckdb.connect()
        connection.register_filesystem(ObjectStoreFileSystem(object_store))
        connection.execute("CREATE TABLE t AS SELECT i AS timestep_index FROM range(3) tbl(i)")
        for key in ("run/1/series.parquet", "run/2/series.parquet"):
            connection.execute(f"COPY t TO 'objectstore://{key}' (FORMAT parquet)")

        found = connection.execute(
            "SELECT count(*) FROM read_parquet('objectstore://run/*/series.parquet')"
        ).fetchone()

        assert found is not None
        assert found[0] == 6
