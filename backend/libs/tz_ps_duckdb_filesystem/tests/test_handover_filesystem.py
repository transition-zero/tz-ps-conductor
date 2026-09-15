"""DuckDB reads and writes a handover's two objects, and no key leaves the handover."""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import duckdb
import pytest
from tz_ps_duckdb_filesystem import (
    PARQUET_COPY_OPTIONS,
    SERIES,
    TOPOLOGY,
    HandoverFileSystem,
)
from tz_ps_models import ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ObjectNotFoundError,
    ObjectStore,
    SeekableBinaryStream,
    WritableBinaryStream,
)


class _Store:
    """A stub, because tz_ps_testing sits above this distribution."""

    def __init__(self) -> None:
        self.objects: dict[ObjectKey, bytes] = {}

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        if key not in self.objects:
            raise ObjectNotFoundError(key)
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
        connection.register_filesystem(HandoverFileSystem(handover))
        yield connection


def test_duckdb_writes_the_series_object_and_reads_it_back(handover: NetworkHandover) -> None:
    with _connected(handover) as connection:
        connection.execute("CREATE TABLE t AS SELECT range AS value FROM range(2000)")
        connection.execute(f"COPY (SELECT * FROM t) TO '{SERIES}' (FORMAT PARQUET)")

    with _connected(handover) as connection:
        found = connection.execute(f"SELECT count(*) FROM read_parquet('{SERIES}')").fetchone()

    assert found is not None
    assert found[0] == 2000


def test_the_series_it_writes_is_the_handover_s_own_object(
    handover: NetworkHandover, store: _Store
) -> None:
    with _connected(handover) as connection:
        connection.execute(f"COPY (SELECT 1 AS value) TO '{SERIES}' (FORMAT PARQUET)")

    assert list(store.objects) == [ObjectKey("handover/run-91f3/input/series.parquet")]


def test_a_second_write_replaces_the_object_the_first_one_left(
    handover: NetworkHandover,
) -> None:
    """A retried attempt writes the keys its predecessor wrote, so a refusal here would
    fail every retry."""
    with _connected(handover) as connection:
        connection.execute(f"COPY (SELECT 1 AS value) TO '{SERIES}' ({PARQUET_COPY_OPTIONS})")
        connection.execute(f"COPY (SELECT 2 AS value) TO '{SERIES}' ({PARQUET_COPY_OPTIONS})")

    with _connected(handover) as connection:
        found = connection.execute(f"SELECT value FROM read_parquet('{SERIES}')").fetchone()

    assert found is not None
    assert found[0] == 2


def test_the_topology_is_a_second_object(handover: NetworkHandover, store: _Store) -> None:
    with handover.open_topology_for_write() as stream:
        stream.write(b'{"name": "a network"}')

    with _connected(handover) as connection:
        found = connection.execute(f"SELECT name FROM read_json('{TOPOLOGY}')").fetchone()

    assert found is not None
    assert found[0] == "a network"


def test_a_path_it_does_not_serve_is_refused(handover: NetworkHandover) -> None:
    filesystem = HandoverFileSystem(handover)

    with pytest.raises(ValueError, match="handover"):
        filesystem._open("handover://elsewhere")


def test_an_unwritten_object_reads_as_absent(handover: NetworkHandover) -> None:
    filesystem = HandoverFileSystem(handover)

    with pytest.raises(FileNotFoundError):
        filesystem.info(SERIES)


def test_it_reports_the_size_it_wrote(handover: NetworkHandover, store: _Store) -> None:
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1PAR1")

    assert HandoverFileSystem(handover).info(SERIES)["size"] == 8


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

    with HandoverFileSystem(_handover(store))._open(SERIES) as stream:
        assert stream.read() == b"mine"
    with HandoverFileSystem(other)._open(SERIES) as stream:
        assert stream.read() == b"theirs"


def test_ls_refuses_a_path_this_handover_does_not_hold(store: _Store) -> None:
    # A filesystem bound to two objects must not answer for a third path.
    filesystem = HandoverFileSystem(_handover(store))

    with pytest.raises(ValueError, match="elsewhere"):
        filesystem.ls("handover://elsewhere")


def test_opening_a_missing_object_reads_as_an_absent_file(store: _Store) -> None:
    # fsspec reads only an OSError as an absence, so DuckDB needs FileNotFoundError.
    filesystem = HandoverFileSystem(_handover(store))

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
    filesystem = HandoverFileSystem(handover)

    with pytest.raises(ValueError, match="a handover serves"):
        filesystem._open(SERIES, mode=mode)


def test_a_forward_only_write_stream_reports_that_it_cannot_seek() -> None:
    handover = _handover(_ForwardOnlyStore())
    filesystem = HandoverFileSystem(handover)

    with filesystem._open(SERIES, mode="wb") as stream:
        assert stream.seekable() is False
        with pytest.raises(io.UnsupportedOperation):
            stream.seek(0)
        with pytest.raises(io.UnsupportedOperation):
            stream.tell()


def test_a_seekable_write_stream_still_seeks(handover: NetworkHandover) -> None:
    # The local adapter hands out a real file object, and DuckDB's parquet writer is
    # free to use it.
    filesystem = HandoverFileSystem(handover)

    with filesystem._open(SERIES, mode="wb") as stream:
        stream.write(b"0123")

        assert stream.seekable() is True
        assert stream.tell() == 4
