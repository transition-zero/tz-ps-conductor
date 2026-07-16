"""In-process PyPSA solver (a ``tz_ps_runner`` solver plugin).

Pure compute, unaware of the runner: it advertises ``PyPSASolver`` in the
``tz_ps_runner.solvers`` entry-point group, and the runner's registry discovers
it, instantiates it, and registers it under its ``framework``. Installing this
package is all it takes to enable local PyPSA solving.
"""

from tz_ps_solver_pypsa.solver import PyPSASolver

__all__ = ["PyPSASolver"]
