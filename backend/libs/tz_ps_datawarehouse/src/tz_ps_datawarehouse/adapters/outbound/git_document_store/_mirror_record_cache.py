from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Mapping
from pathlib import Path
from typing import Any, NamedTuple

from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import ParsedDocument
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import FileStamp
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    PARSED_DOCUMENT_CACHE_BYTES,
)

_KEPT_RECORDS = 4
"""Per warehouse: the current version of the few networks a dashboard reads at once."""


class _KeptRecord(NamedTuple):
    stamp: FileStamp
    parsed: ParsedDocument


class MirrorRecordCache:
    """Shared by request and worker threads. Key a record by its path and its file stamp,
    never by its path alone: a publish renames a fresh record into place, so the stamp is
    what tells the records apart. Each answer is a parse every reader shares, so no caller
    may change it.

    ``budget`` counts the JSON each record was parsed from, as ``CachedReads`` counts the
    documents it holds. A record the whole budget cannot hold is parsed on every read."""

    def __init__(self, budget: int = PARSED_DOCUMENT_CACHE_BYTES) -> None:
        self._budget = budget
        self._held: OrderedDict[Path, _KeptRecord] = OrderedDict()
        self._held_bytes = 0
        self._lock = threading.Lock()

    def find_record(self, path: Path, stamp: FileStamp) -> Mapping[str, Any] | None:
        with self._lock:
            held = self._held.get(path)
            if held is None or held.stamp != stamp:
                return None
            self._held.move_to_end(path)
            return held.parsed.document

    def set_record(self, path: Path, stamp: FileStamp, parsed: ParsedDocument) -> None:
        if parsed.source_bytes > self._budget:
            return
        with self._lock:
            self._discard(path)
            self._held[path] = _KeptRecord(stamp, parsed)
            self._held_bytes += parsed.source_bytes
            while len(self._held) > _KEPT_RECORDS or self._held_bytes > self._budget:
                _, evicted = self._held.popitem(last=False)
                self._held_bytes -= evicted.parsed.source_bytes

    def _discard(self, path: Path) -> None:
        held = self._held.pop(path, None)
        if held is not None:
            self._held_bytes -= held.parsed.source_bytes
