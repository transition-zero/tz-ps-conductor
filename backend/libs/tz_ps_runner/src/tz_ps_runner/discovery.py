"""Entry-point discovery of solvers.

A solver package advertises a zero-arg registration hook in the
``tz_ps_runner.solvers`` entry-point group, so installing it is all it takes to
enable it. ``discover_solvers`` runs every hook once, before resolving.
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
