from __future__ import annotations

import threading

from tz_ps_models import (
    ExtendedFloat,
    RecordResult,
    RunId,
    RunResult,
)

from tz_ps_datawarehouse.errors import UnknownResultError
from tz_ps_datawarehouse.result_warehouse import ResultWarehouse


class InMemoryResultWarehouse(ResultWarehouse):
    def __init__(self) -> None:
        self._results: dict[RunId, RunResult] = {}
        self._lock = threading.Lock()

    def put(self, run_id: RunId, results: RunResult) -> RecordResult:
        with self._lock:
            if run_id in self._results:
                return RecordResult.DUPLICATE
            self._results[run_id] = results
        return RecordResult.APPLIED

    def get(self, run_id: RunId) -> RunResult:
        with self._lock:
            try:
                return self._results[run_id]
            except KeyError:
                raise UnknownResultError(run_id) from None

    def exists(self, run_id: RunId) -> bool:
        with self._lock:
            return run_id in self._results

    def attribute(self, run_id: RunId, name: str) -> ExtendedFloat:
        return self.get(run_id).attribute(name)

    def timesteps(self, run_id: RunId) -> tuple[str, ...]:
        return self.get(run_id).timesteps
