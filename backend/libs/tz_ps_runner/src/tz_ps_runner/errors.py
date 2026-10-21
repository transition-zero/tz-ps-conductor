"""Errors private to the runner: none is raised by a port contract.

``UnknownSolverError`` is translated into a ``SolveError`` before it crosses the
seam, so it stays here. An exception travels with the contract that documents it —
``SolveError`` in ``tz_ps_ports``, the store misses in ``tz_ps_datawarehouse``.
"""

from __future__ import annotations


class RunNotFinishedError(ValueError):
    """Raised when results are read from a run that has not finished."""

    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(f"run {run_id!r} has no results (status {status})")
        self.run_id = run_id
        self.status = status


class RunCancelledError(RunNotFinishedError):
    def __init__(self, run_id: str) -> None:
        super().__init__(run_id, "cancelled")


class RunFinishedError(ValueError):
    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(
            f"run {run_id!r} has finished or is writing its results (status {status}), "
            "so it cannot be cancelled"
        )
        self.run_id = run_id
        self.status = status


class NonPositivePollIntervalError(ValueError):
    def __init__(self, poll_seconds: float) -> None:
        super().__init__(f"poll_seconds must be greater than 0, not {poll_seconds}")
        self.poll_seconds = poll_seconds


class UnknownSolverError(KeyError):
    """Raised when no solver is registered for a framework."""

    def __init__(self, framework_name: str, available: list[str]) -> None:
        super().__init__(
            f"no solver registered for framework {framework_name!r}. "
            f"Registered: {sorted(available)}"
        )
        self.framework_name = framework_name
        self.available = available
