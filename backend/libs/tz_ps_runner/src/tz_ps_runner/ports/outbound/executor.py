"""The Executor outbound (driven) port — how/where a solve runs.

This is the async seam: the in-process default runs the solve on a background
thread; later ``CeleryExecutor`` / ``PubSubExecutor`` / ``RemoteExecutor`` run it
on a worker or delegate it to an external service, all behind this one method.
``solve`` is fire-and-forget — it schedules the work and returns; the outcome is
recorded out-of-band via ``update_job_status``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel

from tz_ps_runner.domain.types import JobId


@runtime_checkable
class Executor(Protocol):
    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        """Schedule the solve for this job off the caller's thread and return."""
        ...
