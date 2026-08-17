from __future__ import annotations

import threading
import uuid

from tz_ps_models import ResultRef, RunResult

from tz_ps_datawarehouse.errors import UnknownResultError
from tz_ps_datawarehouse.result_warehouse import ResultWarehouse


class InMemoryResultWarehouse(ResultWarehouse):
    def __init__(self) -> None:
        self._results: dict[str, RunResult] = {}
        self._lock = threading.Lock()

    def put(self, results: RunResult) -> ResultRef:
        key = uuid.uuid4().hex
        with self._lock:
            self._results[key] = results
        return ResultRef(key=key)

    def get(self, ref: ResultRef) -> RunResult:
        with self._lock:
            try:
                return self._results[ref.key]
            except KeyError:
                raise UnknownResultError(ref) from None
