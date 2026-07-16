"""The solver registry — resolve a Solver by framework name.

Solvers are contributed by installed plugin packages (see ``discovery``), keyed
by the same tidied framework name Framework uses.

Binding is by-installation only (no config layer): ``get_solver`` returns the
framework-specific solver, else the default, else raises. So a local package
binds its framework, and you cannot route a locally-installed framework to the
remote solver without uninstalling. A per-framework config layer (framework ->
solver name) is the additive growth path — the ports and these functions do not
change.
"""

from __future__ import annotations

from tz_ps_dw_models.framework import _tidy_framework_name

from tz_ps_runner.domain.errors import UnknownSolverError
from tz_ps_runner.ports.outbound.solver import Solver

_solvers: dict[str, Solver] = {}
_default_solver: Solver | None = None


def register_solver(framework_name: str, solver: Solver) -> Solver:
    """Register a solver for a framework (first wins), keyed by tidied name."""
    key = _tidy_framework_name(framework_name)
    if key in _solvers:
        return _solvers[key]
    _solvers[key] = solver
    return solver


def register_default_solver(solver: Solver) -> Solver:
    """Register the catch-all solver for frameworks with no specific one (first wins)."""
    global _default_solver
    if _default_solver is None:
        _default_solver = solver
    return _default_solver


def get_solver(framework_name: str) -> Solver:
    """Resolve a framework's solver (specific, else default, else raise); no discovery."""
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
