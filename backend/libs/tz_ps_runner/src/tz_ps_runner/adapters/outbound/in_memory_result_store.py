"""In-memory ResultStore adapter (v1); results live only for the process lifetime."""

from __future__ import annotations

import threading
import uuid

from tz_ps_runner.domain.errors import UnknownResultError
from tz_ps_runner.domain.types import ResultRef
from tz_ps_runner.ports.outbound.result_store import ResultStore


class InMemoryResultStore(ResultStore):
    def __init__(self) -> None:
        self._results: dict[str, object] = {}
        self._lock = threading.Lock()

    def put(self, results: object) -> ResultRef:
        key = uuid.uuid4().hex
        with self._lock:
            self._results[key] = results
        return ResultRef(key=key)

    def get(self, ref: ResultRef) -> object:
        with self._lock:
            try:
                return self._results[ref.key]
            except KeyError:
                raise UnknownResultError(ref) from None
