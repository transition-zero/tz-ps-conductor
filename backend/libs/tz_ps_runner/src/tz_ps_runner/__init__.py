"""The execution layer: fire-and-forget model solving.

``Network.solve()`` returns a ``JobHandle`` immediately; the result is delivered
later via the ``Runner``'s ``update_job_status`` handler and read back by job id.

Two seams: a ``Solver`` is pure per-framework compute; an ``Executor`` is how/where
that compute runs (in-process in v1, later Celery / pub-sub / remote). The
``Runner`` is the composition root — it owns the stores, the solver registry, and
the executor, and exposes the seam as methods. A module-level default ``runner``
gives zero-DI ergonomics.

Laid out by hexagonal role: ``domain`` (types, handle, errors), ``ports/outbound``
(``Solver`` / ``Executor`` / ``JobStore`` / ``ResultStore``), ``adapters/outbound``
(in-memory stores + in-process executor), ``registry`` (``SolverRegistry``), and
``runner`` (the ``Runner`` composition root). All public names are re-exported here.
"""

from __future__ import annotations

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.domain.errors import (
    SolveFailure,
    UnknownJobError,
    UnknownResultError,
    UnknownSolverError,
)
from tz_ps_runner.domain.handle import JobHandle
from tz_ps_runner.domain.types import (
    FailureReason,
    Job,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
)
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import Solver
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.runner import Runner, runner

__all__ = [
    # domain
    "Job",
    "JobHandle",
    "JobId",
    "JobStatus",
    "FailureReason",
    "Outcome",
    "ResultRef",
    "SolveFailure",
    "UnknownJobError",
    "UnknownResultError",
    "UnknownSolverError",
    # ports
    "Solver",
    "Executor",
    "JobStore",
    "ResultStore",
    # adapters
    "InMemoryJobStore",
    "InMemoryResultStore",
    "InProcessExecutor",
    # composition root + registry
    "Runner",
    "runner",
    "SolverRegistry",
]
