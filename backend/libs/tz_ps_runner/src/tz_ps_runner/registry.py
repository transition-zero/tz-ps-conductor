"""The solver registry — discovers and holds one Solver per framework.

``discover`` loads the factory advertised in the ``tz_ps_runner.solvers``
entry-point group, calls it with the one ``SolverDependencies`` this registry holds,
and adds each solver under its declared ``framework`` — so installing a solver
package is all it takes.
"""

from __future__ import annotations

import importlib.metadata
import logging
from collections.abc import Callable, Iterable

from tz_ps_models import NamedModel
from tz_ps_ports import Solver, SolverDependencies, SolverFactory, StoppableSolver

from tz_ps_runner.errors import UnknownSolverError

ENTRY_POINT_GROUP = "tz_ps_runner.solvers"

logger = logging.getLogger(__name__)

SolverAdapter = Callable[[Solver], Solver]


class SolverRegistry:
    def __init__(
        self, dependencies: SolverDependencies, adapt: SolverAdapter | None = None
    ) -> None:
        """``adapt`` wraps each solver that ``discover`` creates; ``add_solver`` adds a
        solver as given."""
        self._dependencies = dependencies
        self._adapt = adapt
        self._by_framework: dict[str, Solver] = {}
        self._discovered = False

    def add_solver(self, solver: Solver) -> None:
        """Add a solver under its declared framework. The first one added wins."""
        framework = getattr(solver, "framework", None)
        if not isinstance(framework, str) or not framework:
            raise TypeError(f"{type(solver).__name__} must declare a non-empty 'framework'")
        key = NamedModel.normalise_name(framework, "framework name")
        incumbent = self._by_framework.setdefault(key, solver)
        if incumbent is not solver:
            logger.debug(
                "ignoring %s for framework %r; %s is already registered",
                type(solver).__name__,
                key,
                type(incumbent).__name__,
            )

    def get_solver(self, framework: str) -> Solver:
        """The solver for a framework, discovering installed ones first when it has none."""
        key = NamedModel.normalise_name(framework, "framework name")
        if key not in self._by_framework:
            self.discover()
        try:
            return self._by_framework[key]
        except KeyError:
            raise UnknownSolverError(framework, list(self._by_framework)) from None

    def discover(self) -> None:
        """Load and add every solver advertised through an entry point. Idempotent."""
        if self._discovered:
            return
        self._add_discovered(importlib.metadata.entry_points(group=ENTRY_POINT_GROUP))
        self._discovered = True

    def discover_framework(self, framework: str) -> None:
        """Load and add only the solvers whose entry point is named for ``framework``, in any
        case, so a solve process creates no other framework's solver."""
        key = NamedModel.normalise_name(framework, "framework name")
        self._add_discovered(
            entry_point
            for entry_point in importlib.metadata.entry_points(group=ENTRY_POINT_GROUP)
            if NamedModel.normalise_name(entry_point.name) == key
        )

    def _add_discovered(self, entry_points: Iterable[importlib.metadata.EntryPoint]) -> None:
        for entry_point in entry_points:
            try:
                factory: SolverFactory = entry_point.load()
                created = factory(self._dependencies)
                self.add_solver(created if self._adapt is None else self._adapt(created))
            except Exception:
                logger.exception("skipping solver plugin %r", entry_point.name)

    def stop(self) -> None:
        """Stop each solver that is a StoppableSolver, each in turn, so one that fails does
        not keep another's processes running."""
        for solver in list(self._by_framework.values()):
            if isinstance(solver, StoppableSolver):
                try:
                    solver.stop()
                except Exception:
                    logger.exception("could not stop the %s solver", solver.framework)

    def clear_solvers(self) -> None:
        """Drop all registered solvers and let discovery run again. For tests."""
        self._by_framework.clear()
        self._discovered = False
