from __future__ import annotations

import threading
from collections import OrderedDict

from tz_ps_models import NetworkRecord

_CACHED_RECORDS = 32
"""Per warehouse, because a record holds its network's timestep labels, about 0.6 MB for
a year of hours."""


class RecordCache:
    """Least recently read goes first. Shared by request and worker threads.

    A record at a commit never changes: the commit sha fixes its document, its root
    commit and its metadata. Keep no record a ref names instead, which can move.
    """

    def __init__(self) -> None:
        self._held: OrderedDict[tuple[str, str], NetworkRecord] = OrderedDict()
        self._lock = threading.Lock()

    def find_record(self, commit_sha: str, name_segment: str) -> NetworkRecord | None:
        key = (commit_sha, name_segment)
        with self._lock:
            if key not in self._held:
                return None
            self._held.move_to_end(key)
            return self._held[key]

    def set_record(self, commit_sha: str, name_segment: str, record: NetworkRecord) -> None:
        key = (commit_sha, name_segment)
        with self._lock:
            self._held[key] = record
            self._held.move_to_end(key)
            while len(self._held) > _CACHED_RECORDS:
                self._held.popitem(last=False)
