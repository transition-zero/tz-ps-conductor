"""A handover addresses two objects and gives out neither key."""

from __future__ import annotations

import io
import pickle
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import (
    DuplicateHandoverKeyError,
    NetworkHandover,
    NetworkHandoverRecord,
    ObjectStore,
    SeekableBinaryStream,
    WritableBinaryStream,
)

TOPOLOGY = ObjectKey("handover/run-91f3/output/topology.json")

SERIES = ObjectKey("handover/run-91f3/output/series.parquet")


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


def _handover(store: ObjectStore) -> NetworkHandover:
    return NetworkHandover(store, topology=TOPOLOGY, series=SERIES)


def test_each_half_reaches_its_own_object() -> None:
    store = _Store()
    handover = _handover(store)

    with handover.open_topology_for_write() as stream:
        stream.write(b'{"name": "a network"}')
    with handover.open_series_for_write() as stream:
        stream.write(b"PAR1")

    with handover.open_topology_for_read() as stream:
        assert stream.read() == b'{"name": "a network"}'
    with handover.open_series_for_read() as stream:
        assert stream.read() == b"PAR1"


def test_a_record_reaches_the_same_two_objects() -> None:
    store = _Store()
    with _handover(store).open_series_for_write() as stream:
        stream.write(b"PAR1")

    rebuilt = NetworkHandover.build_from_record(_handover(store).as_record(), store)

    with rebuilt.open_series_for_read() as stream:
        assert stream.read() == b"PAR1"


def test_a_record_survives_a_checkpoint() -> None:
    """A durable step's return value is pickled into a database and read back in a
    later process, so a field of an unpicklable type breaks recovery and no test
    nearer to it."""
    record = _handover(_Store()).as_record()

    restored = pickle.loads(pickle.dumps(record))

    assert restored == record
    assert isinstance(restored.topology, ObjectKey)


@pytest.mark.inspects_code
def test_a_handover_gives_out_no_key() -> None:
    handover = _handover(_Store())

    public = {name for name in dir(handover) if not name.startswith("_")}

    assert public == {
        "open_topology_for_read",
        "open_series_for_read",
        "open_topology_for_write",
        "open_series_for_write",
        "as_record",
        "build_from_record",
        "discard",
        "series",
        "topology",
    }


def test_a_handover_refuses_one_key_for_both_objects() -> None:
    # The two halves would alias one object, so writing the parquet series over the
    # JSON topology would succeed and lose it.
    with pytest.raises(DuplicateHandoverKeyError, match=str(TOPOLOGY)):
        NetworkHandover(_Store(), topology=TOPOLOGY, series=TOPOLOGY)


def test_a_record_refuses_one_key_for_both_objects() -> None:
    record = NetworkHandoverRecord(topology=TOPOLOGY, series=TOPOLOGY)

    with pytest.raises(DuplicateHandoverKeyError):
        NetworkHandover.build_from_record(record, _Store())
