"""In-process Executor adapter (v1): schedule the LocalSolveWorker on a background
thread. It knows only about scheduling — the solve itself is the worker's."""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.worker import LocalSolveWorker

Spawn = Callable[[Callable[[], None]], None]


def _thread_spawn(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


class InProcessExecutor(Executor):
    def __init__(self, worker: LocalSolveWorker, spawn: Spawn = _thread_spawn) -> None:
        self._worker = worker
        self._spawn = spawn

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self._spawn(lambda: self._worker.run(job_id, model, params))
