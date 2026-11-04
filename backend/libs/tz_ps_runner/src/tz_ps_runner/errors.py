"""Errors private to the runner: none is raised by a port contract.

``UnknownSolverError`` is translated into a ``SolveError`` before it crosses the
seam, so it stays here. An exception travels with the contract that documents it —
``SolveError`` in ``tz_ps_ports``, the store misses in ``tz_ps_datawarehouse``.
"""

from __future__ import annotations


class RunHasNoResultsError(ValueError):
    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(f"run {run_id!r} has no results (status {status})")
        self.run_id = run_id
        self.status = status


class RunNotFinishedError(RunHasNoResultsError):
    """Raised when results are read from a run that has not finished."""


class RunCancelledError(RunHasNoResultsError):
    def __init__(self, run_id: str) -> None:
        super().__init__(run_id, "cancelled")


class RunFinishedError(ValueError):
    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(
            f"run {run_id!r} has finished (status {status}), so it cannot be cancelled"
        )
        self.run_id = run_id
        self.status = status


class RunWritingResultsError(ValueError):
    def __init__(self, run_id: str) -> None:
        super().__init__(f"run {run_id!r} is writing its results, so it cannot be cancelled")
        self.run_id = run_id


class UnknownSolverError(KeyError):
    """Raised when no solver is registered for a framework."""

    def __init__(self, framework_name: str, available: list[str]) -> None:
        super().__init__(
            f"no solver registered for framework {framework_name!r}. "
            f"Registered: {sorted(available)}"
        )
        self.framework_name = framework_name
        self.available = available
