"""The execution layer: coordinate and schedule model solves.

A solve is fire-and-forget: ``Network.solve()`` submits work and returns a
``JobHandle`` carrying a job id. The result arrives later through a separate
inbound path — the ambient ``update_job_status`` handler — and is read back by id,
never as a return value. This keeps the seam identical whether the executor is
the in-process local solver (v1) or, later, a queue / cloud / external solver.

Layout mirrors hexagonal roles so the tree tells the story:

* ``domain/``          — value types (``types``), the ``JobHandle`` (``handle``),
                         and the failure vocabulary (``errors``).
* ``ports/outbound/``  — the driven ports (contracts) the runner needs from the
                         world: ``Solver``, ``JobStore``, ``ResultStore``.
* ``adapters/outbound/`` — v1 implementations of those ports (the in-memory
                         stores). The PyPSA ``Solver`` adapter lives in
                         its own package, ``tz_ps_pypsa``.
* ``service``          — the composition root: the ambient stores and the single
                         status handlers (``update_job_status`` / ``mark_running``).
* ``registry``         — resolve a solver by framework name.

Everything worth using is re-exported here, so callers import from
``tz_ps_runner`` and never need the internal paths.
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
