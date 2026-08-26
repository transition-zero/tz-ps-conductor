"""The Solver contract — pure, synchronous per-framework compute."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from tz_ps_models import NetworkModel, RunResult


@dataclass(frozen=True)
class SeriesDestination:
    """Where a solve writes its bulk series, and the limits it writes under.

    The limits travel with the location because a solver is told, not asked: it sits
    below every composition root, so it takes what it needs as an argument rather than
    reading config itself. Bytes rather than DuckDB's "1GB" spelling, so a solver that
    uses another writer never has to know that format.
    """

    location: Path
    memory_limit_bytes: int
    temp_directory: Path


@dataclass(frozen=True)
class SolveRequest:
    model: NetworkModel
    params: Mapping[str, object]
    destination: SeriesDestination


class Solver(Protocol):
    # The framework this solver handles; the registry keys on it at discovery.
    framework: str

    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def solve(self, request: SolveRequest) -> RunResult:
        """Compute and return results.

        Write every per-timestep series as parquet under ``request.destination``, and
        name that directory in ``RunResult.series``. Parquet is the contract and a
        writer is not: use any tool, so long as the files hold one row per number with
        the columns ``tz_ps_models.SERIES_COLUMNS`` names, in that order. A solver that
        produces no bulk series returns a ``RunResult`` naming none, and everything
        above still works.

        Values covering the whole horizon stay in ``result_parameters`` as constants:
        they have no snapshot axis and there are few of them.

        Raise ``SolveFailure(reason, detail)`` for a domain failure. ``detail`` is
        optional except for ``FailureReason.UNKNOWN``, which requires one.

        Raise ``TransientSolveError(detail)`` when the failure is environmental and a
        retry may succeed. Anything else is treated as permanent.
        """
        ...
