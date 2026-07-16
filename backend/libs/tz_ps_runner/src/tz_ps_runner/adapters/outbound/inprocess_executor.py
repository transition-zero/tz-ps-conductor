"""In-process Executor adapter (v1): run the solve on a background thread.

``solve`` fires ``run_solve`` off the caller's thread and returns, so a slow solve
does not block. Being a daemon thread, an in-flight solve is abandoned if the
process exits — the accepted trade-off for a broker-free, in-process default; a
Celery/pub-sub executor gains durability behind the same port.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId
from tz_ps_runner.execution import run_solve
from tz_ps_runner.ports.outbound.executor import Executor

# How the solve runs off the caller's thread; injectable for tests, defaults to a
# daemon thread.
Spawn = Callable[[Callable[[], None]], None]


def _thread_spawn(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


class InProcessExecutor(Executor):
    def __init__(self, spawn: Spawn = _thread_spawn) -> None:
        self._spawn = spawn

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self._spawn(lambda: run_solve(job_id, model, params))
