"""The plug-in contracts for the solve seam, and the exceptions they raise."""

from __future__ import annotations

from tz_ps_ports.errors import (
    IdempotencyConflictError,
    SolveFailure,
    UnknownJobError,
    UnknownResultError,
)
from tz_ps_ports.executor import Executor
from tz_ps_ports.job_store import JobStore
from tz_ps_ports.result_store import ResultStore
from tz_ps_ports.solver import Solver

__all__ = [
    "Solver",
    "Executor",
    "JobStore",
    "ResultStore",
    "SolveFailure",
    "IdempotencyConflictError",
    "UnknownJobError",
    "UnknownResultError",
]
