"""In-process PyPSA solver (a ``tz_ps_runner`` plugin).

Installing this package enables local PyPSA solving: the runner discovers the
``tz_ps_runner.solvers`` entry point and calls :func:`register`, which binds the
local solver to the ``pypsa`` framework. A deployment that fires solves at a
cloud service simply does not install this package.
"""

from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_runner import register_solver

from tz_ps_solver_pypsa.local_solve import LocalPyPSASolver


def register() -> None:
    """Register the local PyPSA solver for the PyPSA framework.

    The entry-point hook the runner's discovery calls. Idempotent via
    ``register_solver`` (re-registering a framework is a no-op).
    """
    register_solver(FRAMEWORK_NAME, LocalPyPSASolver())


__all__ = ["LocalPyPSASolver", "register"]
