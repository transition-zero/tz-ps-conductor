"""The plug-in contracts for the solve seam."""

from __future__ import annotations

from tz_ps_ports.errors import SolveFailure
from tz_ps_ports.executor import Executor
from tz_ps_ports.solver import Solver
from tz_ps_ports.types import FailureReason, JobId

__all__ = ["Solver", "Executor", "SolveFailure", "FailureReason", "JobId"]
