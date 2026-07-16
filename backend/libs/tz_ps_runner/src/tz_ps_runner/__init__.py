"""The execution layer: fire-and-forget model solving.

``Network.solve()`` returns a ``JobHandle`` immediately; the result is delivered
later via the ambient ``update_job_status`` handler and read back by job id. In
v1 the solver runs in-process; later it may be a queue / cloud / external solver
behind the same seam.

Laid out by hexagonal role: ``domain`` (types, handle, errors),
``ports/outbound`` (``Solver`` / ``JobStore`` / ``ResultStore``),
``adapters/outbound`` (in-memory stores), ``service`` (composition root + status
handlers), ``registry`` + ``discovery``. All public names are re-exported here.
"""

from __future__ import annotations

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.discovery import discover_solvers, reset_registry
from tz_ps_runner.domain.errors import (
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
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import CompletionSink, Solver
from tz_ps_runner.registry import (
    get_solver,
    register_default_solver,
    register_solver,
)
from tz_ps_runner.service import (
    complete_job,
    configure,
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
    "UnknownJobError",
    "UnknownResultError",
    "UnknownSolverError",
    # ports
    "Solver",
    "CompletionSink",
    "JobStore",
    "ResultStore",
    # adapters
    "InMemoryJobStore",
    "InMemoryResultStore",
    # composition + registry
    "configure",
    "job_store",
    "result_store",
    "mark_running",
    "update_job_status",
    "complete_job",
    "register_solver",
    "register_default_solver",
    "get_solver",
    "discover_solvers",
    "reset_registry",
]
