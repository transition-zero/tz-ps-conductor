"""The ResultWarehouse outbound (driven) port: the bytes behind a ``ResultRef``."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ResultRef, SolveResult


class ResultWarehouse(Protocol):
    def put(self, results: SolveResult) -> ResultRef: ...

    def get(self, ref: ResultRef) -> SolveResult:
        """Resolve a ref to its results, or raise UnknownResultError."""
        ...
