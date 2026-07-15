"""The execution layer: coordinate and schedule model solves.

A solve is fire-and-forget: ``Network.solve()`` submits work and returns a
``JobHandle`` carrying a job id. The result arrives later through a separate
inbound path — the ambient ``update_job_status`` handler — and is read back by id,
never as a return value. This keeps the seam identical whether the executor is
the in-process local backend (v1) or, later, a queue / cloud / external solver.

This package owns the whole seam: the value types, the ``JobStore`` /
``ResultStore`` ports, the ``SolverBackend`` port, the ambient composition
(``configure`` / ``job_store`` / ``result_store`` / ``update_job_status``), and
the registry that resolves a backend by framework name. Concrete backends
register into it from above (e.g. ``tz_ps_pypsa``); the composer drives it from
``Network.solve()``.
"""

from __future__ import annotations

from tz_ps_runner.backend import CompletionSink, SolverBackend, complete_job
from tz_ps_runner.handle import JobHandle
from tz_ps_runner.job_store import InMemoryJobStore, JobStore, UnknownJobError
from tz_ps_runner.registry import (
    UnknownBackendError,
    get_backend,
    register_backend,
)
from tz_ps_runner.result_store import (
    InMemoryResultStore,
    ResultStore,
    UnknownResultError,
)
from tz_ps_runner.service import (
    configure,
    job_store,
    mark_running,
    result_store,
    update_job_status,
)
from tz_ps_runner.types import Job, JobId, JobStatus, Outcome, ResultRef

__all__ = [
    "CompletionSink",
    "SolverBackend",
    "complete_job",
    "configure",
    "job_store",
    "result_store",
    "mark_running",
    "update_job_status",
    "register_backend",
    "get_backend",
    "UnknownBackendError",
    "Job",
    "JobHandle",
    "JobId",
    "JobStatus",
    "JobStore",
    "InMemoryJobStore",
    "UnknownJobError",
    "Outcome",
    "ResultRef",
    "ResultStore",
    "InMemoryResultStore",
    "UnknownResultError",
]
