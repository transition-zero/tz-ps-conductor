"""Errors private to the runner: neither is raised by a port contract.

``UnknownSolverError`` is a registry lookup miss the worker translates into a
``SolveFailure`` before it crosses the seam; ``JobNotFinishedError`` is a
``Runner.result`` usage error. The contract exceptions live with their contracts:
``SolveFailure`` and ``UnknownResultError`` in ``tz_ps_ports``, ``UnknownJobError``
and ``IdempotencyConflictError`` in ``tz_ps_datawarehouse``.
"""

from __future__ import annotations


class JobNotFinishedError(ValueError):
    """Raised when results are read from a job that has no successful outcome."""

    def __init__(self, job_id: str, status: str) -> None:
        super().__init__(f"job {job_id!r} has no results (status {status})")
        self.job_id = job_id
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
