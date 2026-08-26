"""The execution layer: fire-and-forget model solving."""

from __future__ import annotations

from tz_ps_models import (
    FailureReason,
    Job,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
)
from tz_ps_ports import Executor, SolveFailure, Solver

from tz_ps_runner.errors import RunNotFinishedError, UnknownSolverError
from tz_ps_runner.handover import HandoverSpace, discard_orphan_handovers
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.runner import AttemptCompletion, Runner
from tz_ps_runner.solve_run import SolveRun
from tz_ps_runner.worker import LocalSolveWorker

__all__ = [
    "AttemptCompletion",
    "Job",
    "JobStatus",
    "NetworkRef",
    "RecordResult",
    "FailureReason",
    "Outcome",
    "SolveFailure",
    "RunNotFinishedError",
    "UnknownSolverError",
    "Solver",
    "Executor",
    "HandoverSpace",
    "discard_orphan_handovers",
    "LocalSolveWorker",
    "Runner",
    "SolveRun",
    "SolverRegistry",
]
