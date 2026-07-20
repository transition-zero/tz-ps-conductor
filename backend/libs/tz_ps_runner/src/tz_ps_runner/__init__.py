"""The execution layer: fire-and-forget model solving."""

from __future__ import annotations

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor
from tz_ps_runner.domain.errors import (
    JobNotFinishedError,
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
    RecordResult,
    ResultRef,
)
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore
from tz_ps_runner.ports.outbound.solver import Solver
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.runner import Runner, runner
from tz_ps_runner.worker import LocalSolveWorker

__all__ = [
    "Job",
    "JobHandle",
    "JobId",
    "JobStatus",
    "RecordResult",
    "FailureReason",
    "Outcome",
    "ResultRef",
    "SolveFailure",
    "JobNotFinishedError",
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
    "runner",
    "SolverRegistry",
]
