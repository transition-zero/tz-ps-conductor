"""Errors private to the runner: neither is raised by a port contract.

``UnknownSolverError`` is translated into a ``SolveFailure`` before it crosses the
seam, so it stays here. An exception travels with the contract that documents it —
``SolveFailure`` in ``tz_ps_ports``, the store misses in ``tz_ps_datawarehouse``.
"""

from __future__ import annotations


class RunNotFinishedError(ValueError):
    """Raised when results are read from a run whose latest attempt has no
    successful outcome."""

    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(f"run {run_id!r} has no results (status {status})")
        self.run_id = run_id
        self.status = status


class UnknownSolverError(KeyError):
    """Raised when no solver is registered for a framework."""

    def __init__(self, framework_name: str, available: list[str]) -> None:
        super().__init__(
            f"no solver registered for framework {framework_name!r}. "
            f"Registered: {sorted(available)}"
        )
        self.framework_name = framework_name
        self.available = available
