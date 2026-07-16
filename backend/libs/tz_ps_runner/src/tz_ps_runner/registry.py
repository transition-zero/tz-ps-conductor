"""The solver registry — discovers and holds one Solver per framework.

``discover`` loads the classes advertised in the ``tz_ps_runner.solvers``
entry-point group and registers each under its declared ``framework`` — so
installing a solver package is all it takes. Binding is by-installation only; a
per-framework config layer would be an additive growth path leaving this unchanged.
"""

from __future__ import annotations

import importlib.metadata
import logging

from tz_ps_dw_models.framework import _tidy_framework_name

from tz_ps_runner.domain.errors import UnknownSolverError
from tz_ps_runner.ports.outbound.solver import Solver

ENTRY_POINT_GROUP = "tz_ps_runner.solvers"

logger = logging.getLogger(__name__)


class SolverRegistry:
    def __init__(self) -> None:
        self._by_framework: dict[str, Solver] = {}
        self._discovered = False

    def register(self, solver: Solver) -> None:
        """Register a solver under its declared framework (first registration wins).

        First-wins is deliberate: it lets a caller pre-empt discovery by registering
        before the first ``get``, which is how a test substitutes a fake for an
        installed solver. The flip side is that entry-point order across environments
        is not deterministic, so two plugins claiming one framework is a coin flip —
        hence the log rather than a silent drop.
        """
        framework = getattr(solver, "framework", None)
        if not isinstance(framework, str) or not framework:
            raise TypeError(f"{type(solver).__name__} must declare a non-empty 'framework'")
        key = _tidy_framework_name(framework)
        incumbent = self._by_framework.setdefault(key, solver)
        if incumbent is not solver:
            logger.debug(
                "ignoring %s for framework %r; %s is already registered",
                type(solver).__name__,
                key,
                type(incumbent).__name__,
            )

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
        for entry_point in importlib.metadata.entry_points(group=ENTRY_POINT_GROUP):
            # One third-party plugin failing to import must not take the others down
            # with it: discovery runs once, so an escape here would leave the registry
            # half-populated and every later get() would report NO_SOLVER_FOUND for
            # solvers that are installed and fine.
            try:
                self.register(entry_point.load()())
            except Exception:
                logger.exception("skipping solver plugin %r", entry_point.name)
        self._discovered = True

    def reset(self) -> None:
        """Drop all registered solvers and let discovery run again. For tests."""
        self._by_framework.clear()
        self._discovered = False
