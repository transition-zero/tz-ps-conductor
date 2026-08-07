"""The Solver contract — pure, synchronous per-framework compute."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from tz_ps_models import NetworkModel, SolveResult


class Solver(Protocol):
    # The framework this solver handles; the registry keys on it at discovery.
    framework: str

    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> SolveResult:
        """Compute and return results.

        Raise ``SolveFailure(reason, detail)`` for a domain failure. ``detail`` is
        optional except for ``FailureReason.UNKNOWN``, which requires one.

        Raise ``TransientSolveError(detail)`` when the failure is environmental and a
        retry may succeed. Anything else is treated as permanent.
        """
        ...
