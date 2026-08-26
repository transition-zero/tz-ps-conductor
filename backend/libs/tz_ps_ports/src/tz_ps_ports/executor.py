"""The Executor contract — how/where a solve runs.

The async seam: an in-process executor runs the solve on a thread; later a
Celery / pub-sub / remote executor runs it on a worker or delegates it. ``solve``
is fire-and-forget — it schedules the work and returns; the outcome is recorded
later by an event or callback triggered by another process (typically).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from tz_ps_models import JobId, NetworkRef


class Executor(Protocol):
    def solve(self, job_id: JobId, network: NetworkRef, params: Mapping[str, object]) -> None:
        """Schedule the solve for this job off the caller's thread and return.

        The network is named rather than carried: the implementer reads the version it
        names, so a whole network is not written into a durable queue per job.
        """
        ...
