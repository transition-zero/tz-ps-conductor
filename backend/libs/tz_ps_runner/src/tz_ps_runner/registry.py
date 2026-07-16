"""The solver registry — discovers and holds one Solver per framework.

Solvers are plain classes that need not know about ``tz_ps_runner``; each declares
a ``framework`` value. ``discover`` loads the classes advertised in the
``tz_ps_runner.solvers`` entry-point group, instantiates them, and registers each
under its framework — so installing a solver package is all it takes to enable
it. Binding is by-installation only (no config layer); a per-framework config
layer would be an additive growth path that leaves this class unchanged.
"""

from __future__ import annotations

import importlib.metadata

from tz_ps_dw_models.framework import _tidy_framework_name

from tz_ps_runner.domain.errors import UnknownSolverError
from tz_ps_runner.ports.outbound.solver import Solver

ENTRY_POINT_GROUP = "tz_ps_runner.solvers"


class SolverRegistry:
    def __init__(self) -> None:
        self._by_framework: dict[str, Solver] = {}
        self._discovered = False

    def register(self, solver: Solver) -> None:
        """Register a solver under its declared framework (first registration wins)."""
        framework = getattr(solver, "framework", None)
        if not isinstance(framework, str) or not framework:
            raise TypeError(f"{type(solver).__name__} must declare a non-empty 'framework'")
        self._by_framework.setdefault(_tidy_framework_name(framework), solver)

    def get(self, framework: str) -> Solver:
        """The solver for a framework, discovering installed ones first."""
        self.discover()
        key = _tidy_framework_name(framework)
        try:
            return self._by_framework[key]
        except KeyError:
            raise UnknownSolverError(framework, list(self._by_framework)) from None

    def discover(self) -> None:
        """Load and register every solver advertised via entry points. Idempotent."""
        if self._discovered:
            return
        self._discovered = True
        for entry_point in importlib.metadata.entry_points(group=ENTRY_POINT_GROUP):
            self.register(entry_point.load()())

    def reset(self) -> None:
        """Drop all registered solvers and let discovery run again. For tests."""
        self._by_framework.clear()
        self._discovered = False


# The ambient registry the runner uses.
solver_registry = SolverRegistry()
