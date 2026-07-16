"""Entry-point discovery of solvers.

A solver lives in its own installable package and advertises itself with an
entry point in the ``tz_ps_runner.solvers`` group whose value is a zero-arg
registration hook — a function that calls ``register_solver`` /
``register_default_solver``. Installing the package is therefore all it takes to
enable its solver; a deployment that fires everything at the cloud simply does
not install the local solver packages.

``discover_solvers`` loads and runs every such hook, once. The composition root
calls it before resolving a solver (``Network.solve`` does).
"""

from __future__ import annotations

import importlib.metadata

from tz_ps_runner.registry import _clear

ENTRY_POINT_GROUP = "tz_ps_runner.solvers"

_discovered = False


def discover_solvers() -> None:
    """Load and run every solver registration hook. Idempotent."""
    global _discovered
    if _discovered:
        return
    _discovered = True
    for entry_point in importlib.metadata.entry_points(group=ENTRY_POINT_GROUP):
        register = entry_point.load()
        register()


def reset_registry() -> None:
    """Clear all registered solvers and let discovery run again. For tests."""
    global _discovered
    _clear()
    _discovered = False
