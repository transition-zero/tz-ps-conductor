from __future__ import annotations

import threading
from collections import OrderedDict

from tz_ps_models import NetworkRecord

_CACHED_RECORDS = 32
"""Per warehouse. A record with no timesteps costs nothing against the label bound."""

_CACHED_TIMESTEP_LABELS = 32 * 8760
"""Per warehouse, 32 years of hourly labels, about 20 MiB. A record holds its network's
labels, so a count of records alone does not bound memory."""


class RecordCache:
    """Shared by request and worker threads. Key a record by its commit sha, never by a
    ref, which can move."""

    def __init__(self) -> None:
        self._held: OrderedDict[tuple[str, str], NetworkRecord] = OrderedDict()
        self._held_labels = 0
        self._lock = threading.Lock()

    def find_record(self, commit_sha: str, name_segment: str) -> NetworkRecord | None:
        key = (commit_sha, name_segment)
        with self._lock:
            held = self._held.get(key)
            if held is None:
                return None
            self._held.move_to_end(key)
        return _build_unshared_record(held)

    def set_record(self, commit_sha: str, name_segment: str, record: NetworkRecord) -> None:
        if len(record.timesteps) > _CACHED_TIMESTEP_LABELS:
            return
        key = (commit_sha, name_segment)
        held = _build_unshared_record(record)
        with self._lock:
            if key in self._held:
                return
            self._held[key] = held
            self._held_labels += len(held.timesteps)
            while len(self._held) > _CACHED_RECORDS or self._held_labels > _CACHED_TIMESTEP_LABELS:
                _, evicted = self._held.popitem(last=False)
                self._held_labels -= len(evicted.timesteps)

    def discard_record(self, commit_sha: str) -> None:
        """Every held record of that commit, for a write that changed what a read of it
        answers without making a version of its own."""
        with self._lock:
            for key in [held for held in self._held if held[0] == commit_sha]:
                self._held_labels -= len(self._held.pop(key).timesteps)


def _build_unshared_record(record: NetworkRecord) -> NetworkRecord:
    """A frozen record still holds two dicts, so each caller gets its own."""
    return record.model_copy(
        update={
            "metadata": dict(record.metadata),
            "component_counts": dict(record.component_counts),
        }
    )
