"""DuckDB reads and writes stored objects, and no key leaves it."""

from __future__ import annotations

import gc
import io
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import duckdb
import pytest
from tz_ps_duckdb_filesystem import (
    PARQUET_COPY_OPTIONS,
    RUN_VALUES_URL,
    SERIES_URL,
    TOPOLOGY_URL,
    StoredObjectFileSystem,
    build_url,
)
from tz_ps_models import ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ObjectNotFoundError,
    ObjectStore,
    SeekableBinaryStream,
    StoredObject,
    WritableBinaryStream,
)


class _Store:
    """A stub, because tz_ps_testing sits above this distribution."""

    def __init__(self) -> None:
        self.objects: dict[ObjectKey, bytes] = {}
        self.reads = 0

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        if key not in self.objects:
            raise ObjectNotFoundError(key)
        self.reads += 1
        return io.BytesIO(self.objects[key])

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        stream = io.BytesIO()
        yield stream
        self.objects[key] = stream.getvalue()

    def exists(self, key: ObjectKey) -> bool:
        return key in self.objects

    def discard(self, key: ObjectKey) -> None:
        self.objects.pop(key, None)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        return iter(())


def _handover(store: ObjectStore) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey("handover/run-91f3/input/topology.json"),
        series=ObjectKey("handover/run-91f3/input/series.parquet"),
    )


@pytest.fixture()
def store() -> _Store:
    return _Store()


@pytest.fixture()
def handover(store: _Store) -> NetworkHandover:
    return _handover(store)


@contextmanager
def _connected(handover: NetworkHandover) -> Iterator[duckdb.DuckDBPyConnection]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        yield connection


def test_a_second_write_replaces_the_object_the_first_one_left(
    handover: NetworkHandover,
) -> None:
    """A retried attempt writes the keys its predecessor wrote, so a refusal here would
    fail every retry."""
    with _connected(handover) as connection:
        connection.execute(f"COPY (SELECT 1 AS value) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")
        connection.execute(f"COPY (SELECT 2 AS value) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")

    with _connected(handover) as connection:
        found = connection.execute(f"SELECT value FROM read_parquet('{SERIES_URL}')").fetchone()

    assert found is not None
    assert found[0] == 2


def test_the_topology_is_a_second_object(handover: NetworkHandover, store: _Store) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(b'{"name": "a network"}')

    with _connected(handover) as connection:
        found = connection.execute(f"SELECT name FROM read_json('{TOPOLOGY_URL}')").fetchone()

    assert found is not None
    assert found[0] == "a network"


def test_a_path_it_does_not_serve_is_refused(handover: NetworkHandover) -> None:
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with pytest.raises(ValueError, match="elsewhere"):
        filesystem._open("handover://elsewhere")


def test_an_unwritten_object_reads_as_absent(handover: NetworkHandover) -> None:
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with pytest.raises(FileNotFoundError):
        filesystem.info(SERIES_URL)


def test_it_reports_the_size_it_wrote(handover: NetworkHandover, store: _Store) -> None:
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")

    assert StoredObjectFileSystem.build_for_handover(handover).info(SERIES_URL)["size"] == 8


def test_it_measures_the_object_once_however_often_its_size_is_asked_for(
    handover: NetworkHandover, store: _Store
) -> None:
    # DuckDB asked for the size of one series object 111,401 times in one export.
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")
    filesystem = StoredObjectFileSystem.build_for_handover(handover)
    opened_before = store.reads

    for _ in range(3):
        assert filesystem.info(SERIES_URL)["size"] == 8

    assert store.reads - opened_before == 1


def test_a_write_through_it_makes_the_next_read_answer_the_new_size(
    handover: NetworkHandover,
) -> None:
    # A COPY can write an object and then read it back through the same filesystem.
    filesystem = StoredObjectFileSystem.build_for_handover(handover)
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")
    assert filesystem.info(SERIES_URL)["size"] == 8

    with filesystem._open(SERIES_URL, mode="wb") as stream:
        stream.write(b"PAR1")

    assert filesystem.info(SERIES_URL)["size"] == 4


def test_a_size_asked_for_while_a_write_is_open_is_not_kept(handover: NetworkHandover) -> None:
    filesystem = StoredObjectFileSystem.build_for_handover(handover)
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")

    with filesystem._open(SERIES_URL, mode="wb") as writing:
        writing.write(b"PAR1")
        assert filesystem.info(SERIES_URL)["size"] == 8

    assert filesystem.info(SERIES_URL)["size"] == 4


def test_two_handovers_read_their_own_objects(store: _Store) -> None:
    other = NetworkHandover(
        store,
        topology=ObjectKey("handover/run-other/input/topology.json"),
        series=ObjectKey("handover/run-other/input/series.parquet"),
    )
    with _handover(store).open_series_for_write() as stream:
        stream.write(b"mine")
    with other.open_series_for_write() as stream:
        stream.write(b"theirs")

    with StoredObjectFileSystem.build_for_handover(_handover(store))._open(SERIES_URL) as stream:
        assert stream.read() == b"mine"
    with StoredObjectFileSystem.build_for_handover(other)._open(SERIES_URL) as stream:
        assert stream.read() == b"theirs"


def test_ls_refuses_a_path_this_handover_does_not_hold(store: _Store) -> None:
    # A filesystem bound to two objects must not answer for a third path.
    filesystem = StoredObjectFileSystem.build_for_handover(_handover(store))

    with pytest.raises(ValueError, match="elsewhere"):
        filesystem.ls("handover://elsewhere")


def test_opening_a_missing_object_reads_as_an_absent_file(store: _Store) -> None:
    # fsspec reads only an OSError as an absence, so DuckDB needs FileNotFoundError.
    filesystem = StoredObjectFileSystem.build_for_handover(_handover(store))

    with pytest.raises(FileNotFoundError):
        filesystem._open("handover://series", "rb")


class _ForwardOnlyStream(io.RawIOBase):
    """A write stream that promises only what ``WritableBinaryStream`` declares, which is
    what a streaming upload to a remote store can offer."""

    def __init__(self) -> None:
        self.written = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        self.written.extend(bytes(data))
        return len(bytes(data))


class _ForwardOnlyStore(_Store):
    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        stream = _ForwardOnlyStream()
        yield stream
        self.objects[key] = bytes(stream.written)


@pytest.mark.parametrize("mode", ["ab", "xb", "wb+", "rb+", "r+", "w"])
def test_a_mode_the_handover_cannot_serve_is_refused(handover: NetworkHandover, mode: str) -> None:
    # An object store write replaces, so append and exclusive-create cannot be honoured
    # and must not be answered with a replacement.
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with pytest.raises(ValueError, match="a stored object is served in"):
        filesystem._open(SERIES_URL, mode=mode)


def test_a_forward_only_write_stream_reports_that_it_cannot_seek() -> None:
    handover = _handover(_ForwardOnlyStore())
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with filesystem._open(SERIES_URL, mode="wb") as stream:
        assert stream.seekable() is False
        with pytest.raises(io.UnsupportedOperation):
            stream.seek(0)
        with pytest.raises(io.UnsupportedOperation):
            stream.tell()


def test_a_seekable_write_stream_still_seeks(handover: NetworkHandover) -> None:
    # The local adapter hands out a real file object, and DuckDB's parquet writer is
    # free to use it.
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with filesystem._open(SERIES_URL, mode="wb") as stream:
        stream.write(b"0123")

        assert stream.seekable() is True
        assert stream.tell() == 4


def _build_series_only_filesystem(store: ObjectStore) -> StoredObjectFileSystem:
    return StoredObjectFileSystem(
        series=StoredObject(store, ObjectKey("upload/91f3/series.parquet"))
    )


def test_a_filesystem_given_no_topology_serves_none(store: _Store) -> None:
    filesystem = _build_series_only_filesystem(store)

    with pytest.raises(FileNotFoundError):
        filesystem._open(TOPOLOGY_URL)


def test_a_filesystem_given_no_topology_serves_none_to_write_either(store: _Store) -> None:
    filesystem = _build_series_only_filesystem(store)

    with pytest.raises(FileNotFoundError):
        filesystem._open(TOPOLOGY_URL, mode="wb")


def test_a_filesystem_given_no_topology_lists_its_one_object(store: _Store) -> None:
    assert _build_series_only_filesystem(store).ls(SERIES_URL, detail=False) == ["series"]


def test_a_handover_lists_both_of_its_objects(handover: NetworkHandover) -> None:
    listed = StoredObjectFileSystem.build_for_handover(handover).ls(SERIES_URL)

    assert [entry["name"] for entry in listed] == ["series", "topology"]


def _output_handover(store: ObjectStore) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey("handover/run-91f3/output/topology.json"),
        series=ObjectKey("handover/run-91f3/output/series.parquet"),
        run_values=ObjectKey("handover/run-91f3/output/run_values.parquet"),
    )


def test_the_run_values_are_a_third_object(store: _Store) -> None:
    handover = _output_handover(store)
    with _connected(handover) as connection:
        connection.execute(
            f"COPY (SELECT 3 AS value) TO '{RUN_VALUES_URL}' ({PARQUET_COPY_OPTIONS})"
        )
        found = connection.execute(f"SELECT value FROM read_parquet('{RUN_VALUES_URL}')").fetchone()

    assert found == (3,)
    assert ObjectKey("handover/run-91f3/output/run_values.parquet") in store.objects


def test_a_handover_with_no_run_values_object_reads_them_as_absent(
    handover: NetworkHandover,
) -> None:
    filesystem = StoredObjectFileSystem.build_for_handover(handover)

    with pytest.raises(FileNotFoundError):
        filesystem.info(RUN_VALUES_URL)


def _write_values(parquet: StoredObject, values: tuple[int, ...]) -> None:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        rows = " UNION ALL ".join(f"SELECT {value} AS value" for value in values)
        connection.execute(f"COPY ({rows}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")


def test_one_statement_reads_two_named_objects_into_the_series(store: _Store) -> None:
    first = StoredObject(store, ObjectKey("workflow-run/run-7/load/series.parquet"))
    second = StoredObject(store, ObjectKey("handover/job-1/1/output/series.parquet"))
    merged = StoredObject(store, ObjectKey("workflow-run/run-7/solve/series.parquet"))
    _write_values(first, (1, 2))
    _write_values(second, (3,))
    filesystem = StoredObjectFileSystem(series=merged, named={"first": first, "second": second})

    with duckdb.connect() as connection:
        connection.register_filesystem(filesystem)
        connection.execute(
            f"COPY (SELECT value FROM read_parquet('{build_url('first')}') UNION ALL "
            f"SELECT value FROM read_parquet('{build_url('second')}')) "
            f"TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
        )
        found = connection.execute(
            f"SELECT value FROM read_parquet('{SERIES_URL}') ORDER BY value"
        ).fetchall()

    assert found == [(1,), (2,), (3,)]


def test_a_name_it_was_not_given_is_still_refused(store: _Store) -> None:
    named = StoredObject(store, ObjectKey("workflow-run/run-7/load/series.parquet"))
    filesystem = StoredObjectFileSystem(
        series=StoredObject(store, ObjectKey("upload/91f3/series.parquet")),
        named={"first": named},
    )

    with pytest.raises(ValueError, match="elsewhere"):
        filesystem._open(build_url("elsewhere"))


def test_a_named_object_is_listed_after_the_series(store: _Store) -> None:
    named = StoredObject(store, ObjectKey("workflow-run/run-7/load/series.parquet"))
    filesystem = StoredObjectFileSystem(
        series=StoredObject(store, ObjectKey("upload/91f3/series.parquet")),
        named={"first": named},
    )

    assert filesystem.ls(SERIES_URL, detail=False) == ["series", "first"]


def test_a_size_measured_while_a_write_commits_is_not_kept(
    handover: NetworkHandover, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read opens the object the write is about to replace, so the size it measures is
    the old one and must not outlive the write."""
    # Arrange
    filesystem = StoredObjectFileSystem.build_for_handover(handover)
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")
    writing = filesystem._open(SERIES_URL, mode="wb")
    writing.write(b"PAR1")
    open_for_read = filesystem._open_for_read

    def _commit_the_write_after_opening(name: str) -> Any:
        opened = open_for_read(name)
        writing.close()
        return opened

    monkeypatch.setattr(filesystem, "_open_for_read", _commit_the_write_after_opening)

    # Act
    measured = filesystem.info(SERIES_URL)["size"]

    # Assert
    monkeypatch.undo()
    assert measured == 8
    assert filesystem.info(SERIES_URL)["size"] == 4


def test_a_write_through_one_name_drops_the_size_kept_under_another(store: _Store) -> None:
    """Two names can serve one object, so a write through either replaces what both
    measure."""
    # Arrange
    shared = StoredObject(store, ObjectKey("handover/job-1/1/input/series.parquet"))
    filesystem = StoredObjectFileSystem(series=shared, named={"alias": shared})
    with shared.open_for_write() as stream:
        stream.write(b"PAR1PAR1")
    assert filesystem.info(build_url("alias"))["size"] == 8

    # Act
    with filesystem._open(SERIES_URL, mode="wb") as writing:
        writing.write(b"PAR1")

    # Assert
    assert filesystem.info(build_url("alias"))["size"] == 4


def test_a_size_measured_while_a_write_is_open_is_not_kept_past_the_commit(
    handover: NetworkHandover, store: _Store
) -> None:
    """The write commits as its stream closes, so a size measured before that is the size
    of the object the write replaces."""
    # Arrange
    filesystem = StoredObjectFileSystem.build_for_handover(handover)
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")
    writing = filesystem._open(SERIES_URL, mode="wb")
    writing.write(b"PAR1")
    assert filesystem.info(SERIES_URL)["size"] == 8

    # Act
    measured = store.reads
    filesystem.info(SERIES_URL)

    # Assert
    assert store.reads - measured == 1, "the size of an object a write is open on is measured again"


class _RefusingWriteStore(_Store):
    """Its write stream never opens, as a disk error stops a real one from opening."""

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        raise OSError("this object store cannot open a write stream")
        yield io.BytesIO()  # pragma: no cover


def _build_refusing_filesystem() -> tuple[StoredObjectFileSystem, _RefusingWriteStore]:
    store = _RefusingWriteStore()
    handover = _handover(store)
    store.objects[ObjectKey("handover/run-91f3/input/series.parquet")] = b"PAR1PAR1"
    return StoredObjectFileSystem.build_for_handover(handover), store


def _assert_a_size_is_kept(filesystem: StoredObjectFileSystem, store: _RefusingWriteStore) -> None:
    assert filesystem.info(SERIES_URL)["size"] == 8
    measured = store.reads
    filesystem.info(SERIES_URL)
    assert store.reads == measured, "no size is kept, so every read measures the object again"


def test_a_write_that_never_opens_leaves_no_open_write_behind_it() -> None:
    """A caller that holds the refusal holds the stream that never opened with it, so the
    stream's own close cannot end the write while that caller lives."""
    # Arrange
    filesystem, store = _build_refusing_filesystem()

    # Act
    held: OSError | None = None
    try:
        filesystem._open(SERIES_URL, mode="wb")
    except OSError as refusal:
        held = refusal

    # Assert
    assert held is not None
    _assert_a_size_is_kept(filesystem, store)


def test_a_write_that_never_opens_is_ended_once_and_not_twice() -> None:
    """Once the refusal goes, the stream that never opened is finalised, and its close runs.
    A close that ended the write a second time would take the count of open writes below
    zero, where the filesystem keeps no size at all."""
    # Arrange
    filesystem, store = _build_refusing_filesystem()

    # Act
    with pytest.raises(OSError):
        filesystem._open(SERIES_URL, mode="wb")
    gc.collect()

    # Assert
    _assert_a_size_is_kept(filesystem, store)
