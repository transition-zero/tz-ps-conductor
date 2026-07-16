"""In-process PyPSA solver (a ``tz_ps_runner`` plugin); installing it enables local solving.

A deployment that fires solves at a cloud service simply does not install it.
"""

from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_runner import register_solver

from tz_ps_solver_pypsa.local_solve import LocalPyPSASolver


def register() -> None:
    """The entry-point discovery hook; registers the local PyPSA solver for ``pypsa``."""
    register_solver(FRAMEWORK_NAME, LocalPyPSASolver())


__all__ = ["LocalPyPSASolver", "register"]
