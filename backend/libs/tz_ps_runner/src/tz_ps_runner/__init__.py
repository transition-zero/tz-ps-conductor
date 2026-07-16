"""The execution layer: fire-and-forget model solving.

``Network.solve()`` returns a ``JobHandle`` immediately; the result is delivered
later via the ambient ``update_job_status`` handler and read back by job id.

Two seams: a ``Solver`` is pure per-framework compute; an ``Executor`` is how/where
that compute runs (in-process in v1, later Celery / pub-sub / remote). The runner
owns both ports plus the job state and the composition root.

Laid out by hexagonal role: ``domain`` (types, handle, errors), ``ports/outbound``
(``Solver`` / ``Executor`` / ``JobStore`` / ``ResultStore``), ``adapters/outbound``
(in-memory stores + in-process executor), ``execution`` (``run_solve``),
``service`` (composition root + status handlers), and ``registry`` (the
``SolverRegistry`` that discovers solvers). All public names are re-exported here.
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
from tz_ps_runner.execution import run_solve
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import Solver
from tz_ps_runner.registry import SolverRegistry, solver_registry
from tz_ps_runner.service import (
    complete_job,
    configure,
    executor,
    job_store,
    mark_running,
    result_store,
    update_job_status,
)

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
    # composition + registry
    "configure",
    "job_store",
    "result_store",
    "executor",
    "run_solve",
    "mark_running",
    "update_job_status",
    "complete_job",
    "SolverRegistry",
    "solver_registry",
]
