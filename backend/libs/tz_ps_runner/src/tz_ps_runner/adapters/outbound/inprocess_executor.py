"""In-process Executor adapter (v1): run the solve on a background thread."""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId
from tz_ps_runner.ports.outbound.executor import Executor

RunSolve = Callable[[JobId, NetworkModel, Mapping[str, object]], None]
Spawn = Callable[[Callable[[], None]], None]


def _thread_spawn(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


class InProcessExecutor(Executor):
    def __init__(self, run: RunSolve, spawn: Spawn = _thread_spawn) -> None:
        self._run = run
        self._spawn = spawn

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self._spawn(lambda: self._run(job_id, model, params))
