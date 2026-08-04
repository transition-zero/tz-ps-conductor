"""The execution layer: fire-and-forget model solving."""

from __future__ import annotations

from tz_ps_datawarehouse import IdempotencyConflictError, JobStore, UnknownJobError
from tz_ps_models import (
    FailureReason,
    Job,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    ResultRef,
)
from tz_ps_ports import (
    Executor,
    ResultStore,
    SolveFailure,
    Solver,
    UnknownResultError,
)

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.errors import JobNotFinishedError, UnknownSolverError
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.runner import Runner
from tz_ps_runner.solve_job import SolveJob
from tz_ps_runner.worker import LocalSolveWorker

__all__ = [
    "Job",
    "JobId",
    "JobStatus",
    "NetworkRef",
    "RecordResult",
    "FailureReason",
    "Outcome",
    "ResultRef",
    "SolveFailure",
    "JobNotFinishedError",
    "IdempotencyConflictError",
    "UnknownJobError",
    "UnknownResultError",
    "UnknownSolverError",
    "Solver",
    "Executor",
    "JobStore",
    "ResultStore",
    "InMemoryJobStore",
    "InMemoryResultStore",
    "InProcessExecutor",
    "LocalSolveWorker",
    "Runner",
    "SolveJob",
    "SolverRegistry",
]
