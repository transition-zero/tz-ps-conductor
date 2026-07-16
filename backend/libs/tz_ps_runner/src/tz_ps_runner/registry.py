"""The solver registry — resolve a Solver by framework name.

Solvers are contributed by plugin packages discovered via entry points (see
``discovery``), so installing a package is what enables its solver. dw_models and
framework packages stay pure — no solver is stored on Framework or in a model
package; the runner keeps this registry, keyed by the same tidied framework name
Framework uses, so ``get_solver(network.framework)`` finds the right one.

Binding semantics (deliberate, and a known limitation):

* Binding is determined *purely by what is installed*. There is no config layer.
  ``get_solver`` returns the framework-specific solver if one is registered,
  else the default, else raises. So installing ``tz_ps_solver_pypsa`` binds
  "pypsa" to the local solver; installing only ``tz_ps_solver_remote`` sends
  everything (pypsa included) to the remote default.
* Consequently you cannot, today, keep a local solver installed *and* route its
  framework to the remote solver — installation is the binding. The clean
  deployments avoid this (a cloud image installs only the remote solver; a dev
  box installs the local one).
* First registration wins for both a framework and the default, so relying on
  two packages registering the same framework is unsupported (entry-point order
  is not a contract).

When per-framework routing independent of what is installed is needed, add a
config binding layer on top of discovery (framework -> solver name, e.g. an
adapters.yaml). That is additive: the ports and these functions do not change —
discovery stays "what is available", config becomes "which to use".
"""

from __future__ import annotations

from tz_ps_dw_models.framework import _tidy_framework_name

from tz_ps_runner.domain.errors import UnknownSolverError
from tz_ps_runner.ports.outbound.solver import Solver

_solvers: dict[str, Solver] = {}
_default_solver: Solver | None = None


def register_solver(framework_name: str, solver: Solver) -> Solver:
    """Register a solver for a framework, or return the existing one.

    Keyed by the tidied framework name so it aligns with the Framework registry.
    """
    key = _tidy_framework_name(framework_name)
    if key in _solvers:
        return _solvers[key]
    _solvers[key] = solver
    return solver


def register_default_solver(solver: Solver) -> Solver:
    """Register the catch-all solver for frameworks with no specific one.

    First registration wins, mirroring ``register_solver``.
    """
    global _default_solver
    if _default_solver is None:
        _default_solver = solver
    return _default_solver


def get_solver(framework_name: str) -> Solver:
    """Resolve the solver for a framework.

    Framework-specific solver if one is registered, else the default solver,
    else raise ``UnknownSolverError``. Does not itself trigger discovery — the
    composition root calls ``discover_solvers`` first (as ``Network.solve``
    does).
    """
    # Specific-over-default, and binding is by-installation only (no config
    # override) — see the module docstring's "Binding semantics".
    key = _tidy_framework_name(framework_name)
    solver = _solvers.get(key)
    if solver is not None:
        return solver
    if _default_solver is not None:
        return _default_solver
    raise UnknownSolverError(framework_name, list(_solvers))


def _clear() -> None:
    """Drop all registered solvers. For discovery reset and tests."""
    global _default_solver
    _solvers.clear()
    _default_solver = None
