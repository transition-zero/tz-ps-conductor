"""The plug-in contracts for the solve seam, and the exceptions they raise."""

from __future__ import annotations

from tz_ps_ports.errors import SolveFailure, TransientSolveError
from tz_ps_ports.executor import Executor
from tz_ps_ports.solve_steps import Published, SolveAttempt, SolveSteps, SolveTask
from tz_ps_ports.solver import SeriesDestination, Solver, SolveRequest

__all__ = [
    "Solver",
    "SolveRequest",
    "SeriesDestination",
    "SolveSteps",
    "SolveTask",
    "SolveAttempt",
    "Published",
    "Executor",
    "SolveFailure",
    "TransientSolveError",
]
