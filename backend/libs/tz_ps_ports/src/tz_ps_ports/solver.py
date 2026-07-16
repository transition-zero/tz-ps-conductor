"""The Solver contract — pure, synchronous per-framework compute.

A solver turns a network into results; it knows nothing about jobs, threads, or
completion (that is the ``Executor``'s / runner's job). It declares the
``framework`` it handles so the registry can register it on discovery, and raises
``SolveFailure(reason)`` for a domain failure.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol, runtime_checkable

from tz_ps_dw_models import NetworkModel


@runtime_checkable
class Solver(Protocol):
    # The framework this solver handles; the registry keys on it at discovery.
    framework: str

    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        """Compute and return the results.

        Raise ``SolveFailure(reason)`` for a domain failure (infeasible /
        timed-out); any other exception is recorded as ``SOLVER_ERROR``.
        """
        ...
