"""In-process Calliope solver (a ``tz_ps_runner`` solver plugin)."""

import logging

from tz_ps_solver_calliope.solver import CalliopeSolver

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["CalliopeSolver"]
