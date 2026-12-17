"""A handover is one network in the object store, as two objects: a JSON document that
holds the topology, and a parquet table that holds the series. A handover of a solved
network can hold a third, the parquet table of its run values in ``RUN_VALUES_COLUMNS``.
"""

from __future__ import annotations

from contextlib import AbstractContextManager

from tz_ps_models import HandoverKeys, ObjectKey

from tz_ps_ports.errors import DuplicateHandoverKeyError
from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.stored_object import StoredObject
from tz_ps_ports.streams import SeekableBinaryStream, WritableBinaryStream


class NetworkHandover:
    """The live form, which crosses the Solver port.

    The format is fixed: the topology is JSON and the series and the run values are
    parquet, whatever the size of the network. A caller never sees a key, so the
    warehouse and the solver cannot disagree about where a handover's objects sit.
    """

    def __init__(
        self,
        object_store: ObjectStore,
        *,
        topology: ObjectKey,
        series: ObjectKey,
        run_values: ObjectKey | None = None,
        run_values_by_label: ObjectKey | None = None,
    ) -> None:
        _validate_distinct_keys(topology, series, run_values or run_values_by_label)
        self._record = HandoverKeys(
            topology=topology,
            series=series,
            run_values=run_values,
            run_values_by_label=run_values_by_label,
        )
        self._topology = StoredObject(object_store, topology)
        self._series = StoredObject(object_store, series)
        held = run_values or run_values_by_label
        self._run_values = None if held is None else StoredObject(object_store, held)

    @classmethod
    def build_from_record(cls, record: HandoverKeys, object_store: ObjectStore) -> NetworkHandover:
        return cls(
            object_store,
            topology=record.topology,
            series=record.series,
            run_values=record.run_values,
            run_values_by_label=record.run_values_by_label,
        )

    def as_record(self) -> HandoverKeys:
        return self._record

    @property
    def topology(self) -> StoredObject:
        return self._topology

    @property
    def series(self) -> StoredObject:
        return self._series

    @property
    def run_values(self) -> StoredObject | None:
        """None for a handover that names no run values, such as a solve's input. The one
        object whichever key of ``HandoverKeys`` names it."""
        return self._run_values

    def open_topology_for_read(self) -> SeekableBinaryStream:
        return self._topology.open_for_read()

    def open_series_for_read(self) -> SeekableBinaryStream:
        return self._series.open_for_read()

    def open_topology_for_write(self) -> AbstractContextManager[WritableBinaryStream]:
        return self._topology.open_for_write()

    def open_series_for_write(self) -> AbstractContextManager[WritableBinaryStream]:
        return self._series.open_for_write()

    def discard(self) -> None:
        """Remove every object, and raise nothing when any is already absent.

        A write that goes through DuckDB commits when its stream closes, whether or not
        the caller's work succeeded, so a caller whose write raises has to take the
        half-written objects back out. It cannot name a key to do it, which is why this
        sits here.
        """
        self._topology.discard()
        self._series.discard()
        if self._run_values is not None:
            self._run_values.discard()


def _validate_distinct_keys(
    topology: ObjectKey, series: ObjectKey, run_values: ObjectKey | None
) -> None:
    seen: set[ObjectKey] = set()
    for key in (topology, series, run_values):
        if key is None:
            continue
        if key in seen:
            raise DuplicateHandoverKeyError(key)
        seen.add(key)
