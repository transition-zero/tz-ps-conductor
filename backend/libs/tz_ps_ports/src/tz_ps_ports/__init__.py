"""The plug-in contracts for the solve seam.

The ports adapters implement (``Solver``, ``Executor``) plus the vocabulary they
use (``SolveFailure``, ``FailureReason``, ``JobId``). Depends only on the domain
models, so a solver package can code against these and stay unaware of the runner.
The runner re-exports everything here, so most callers import from ``tz_ps_runner``.
"""

from __future__ import annotations

from tz_ps_ports.errors import SolveFailure
from tz_ps_ports.executor import Executor
from tz_ps_ports.solver import Solver
from tz_ps_ports.types import FailureReason, JobId

__all__ = ["Solver", "Executor", "SolveFailure", "FailureReason", "JobId"]
