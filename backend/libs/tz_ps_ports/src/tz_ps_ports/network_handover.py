"""A handover is one network in the object store, as two objects: a JSON document that
holds the topology, and a parquet table that holds the series.
"""

from __future__ import annotations

from contextlib import AbstractContextManager
from dataclasses import dataclass

from tz_ps_models import ObjectKey

from tz_ps_ports.errors import DuplicateHandoverKeyError
from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.streams import SeekableBinaryStream, WritableBinaryStream


@dataclass(frozen=True)
class NetworkHandoverRecord:
    """The recorded form. A durable step's return value is written into a database and
    read back in a later process, so this holds keys and never a live store."""

    topology: ObjectKey
    series: ObjectKey


class NetworkHandover:
    """The live form, which crosses the Solver port.

    The format is fixed: the topology is JSON and the series are parquet, whatever the
    size of the network. A caller never sees a key, so the warehouse and the solver
    cannot disagree about where a handover's objects sit.
    """

    def __init__(
        self, object_store: ObjectStore, *, topology: ObjectKey, series: ObjectKey
    ) -> None:
        if topology == series:
            raise DuplicateHandoverKeyError(topology)
        self._object_store = object_store
        self._topology = topology
        self._series = series

    @classmethod
    def build_from_record(
        cls, record: NetworkHandoverRecord, object_store: ObjectStore
    ) -> NetworkHandover:
        return cls(object_store, topology=record.topology, series=record.series)

    def as_record(self) -> NetworkHandoverRecord:
        return NetworkHandoverRecord(topology=self._topology, series=self._series)

    def open_topology_for_read(self) -> SeekableBinaryStream:
        return self._object_store.open_for_read_seekable(self._topology)

    def open_series_for_read(self) -> SeekableBinaryStream:
        return self._object_store.open_for_read_seekable(self._series)

    def open_topology_for_write(self) -> AbstractContextManager[WritableBinaryStream]:
        return self._object_store.open_for_write(self._topology)

    def open_series_for_write(self) -> AbstractContextManager[WritableBinaryStream]:
        return self._object_store.open_for_write(self._series)

    def discard(self) -> None:
        """Remove both objects, and raise nothing when either is already absent.

        A write that goes through DuckDB commits when its stream closes, whether or not
        the caller's work succeeded, so a caller whose write raises has to take the
        half-written objects back out. It cannot name a key to do it, which is why this
        sits here.
        """
        self._object_store.discard(self._topology)
        self._object_store.discard(self._series)
