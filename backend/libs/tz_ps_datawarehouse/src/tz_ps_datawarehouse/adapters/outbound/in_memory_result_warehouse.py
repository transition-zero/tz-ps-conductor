from __future__ import annotations

import threading
from collections.abc import Mapping

from tz_ps_models import (
    ComponentKey,
    ExtendedFloat,
    Parameter,
    RecordResult,
    RunId,
    RunResult,
)

from tz_ps_datawarehouse.errors import UnknownResultError
from tz_ps_datawarehouse.result_warehouse import ResultParameterQuery, ResultWarehouse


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

    def result_parameters(
        self, query: ResultParameterQuery
    ) -> Mapping[ComponentKey, tuple[Parameter, ...]]:
        stored = self.get(query.run_id).result_parameters
        matching = {
            key: tuple(_windowed(each, query) for each in parameters if _matches(each, query))
            for key, parameters in stored.items()
        }
        return {key: parameters for key, parameters in matching.items() if parameters}


def _matches(parameter: Parameter, query: ResultParameterQuery) -> bool:
    held = dict(parameter.coordinates)
    return parameter.attribute == query.attribute and all(
        held.get(name) == value for name, value in query.coordinates.items()
    )


def _windowed(parameter: Parameter, query: ResultParameterQuery) -> Parameter:
    if query.start is None and query.end is None:
        return parameter
    windowed: Parameter = parameter.model_copy(
        update={"values": parameter.values[query.start : query.end]}
    )
    return windowed
