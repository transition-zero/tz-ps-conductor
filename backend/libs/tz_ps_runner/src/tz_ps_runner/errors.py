"""Errors the runner raises itself: none is raised by a port contract.

``UnknownSolverError`` is translated into a ``SolveError`` before it crosses the
seam, so it stays here. An exception travels with the contract that documents it —
``SolveError`` in ``tz_ps_ports``, the store misses in ``tz_ps_datawarehouse``.
"""

from __future__ import annotations

from tz_ps_models import ObjectKey


class RunHasNoResultsError(ValueError):
    def __init__(self, run_id: str, status: str) -> None:
        super().__init__(f"run {run_id!r} has no results (status {status})")
        self.run_id = run_id
        self.status = status


class RunNotFinishedError(RunHasNoResultsError):
    """Raised when results are read from a run that has not finished."""


class RunWroteNoResultsError(RunHasNoResultsError):
    """Raised when results are read from a run whose method writes inputs, not results."""

    def __init__(self, run_id: str, method: str) -> None:
        super().__init__(run_id, "succeeded")
        self.method = method

    def __str__(self) -> str:
        return (
            f"run {self.run_id!r} ran method {self.method!r}, which changes inputs and writes "
            "no results"
        )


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


class ResultNotStoredError(ValueError):
    def __init__(self, run_id: str) -> None:
        super().__init__(
            f"run {run_id!r} writes its result to a handover, so no stored result can be read"
        )
        self.run_id = run_id


class HandoverKeyReservedError(ValueError):
    def __init__(self, key: ObjectKey, prefix: str) -> None:
        super().__init__(
            f"object key {str(key)!r} is under {prefix + '/'!r}, where the runner keeps "
            "the handovers it deletes"
        )
        self.key = key


class HandoverKeySharedError(ValueError):
    def __init__(self, key: ObjectKey) -> None:
        super().__init__(
            f"object key {str(key)!r} names two of this run's objects; the input and the "
            "target each need keys of their own"
        )
        self.key = key


class RunTargetMismatchError(ValueError):
    def __init__(self, input_kind: str, target_kind: str) -> None:
        super().__init__(
            "a run that reads a stored version writes a new version, and a run that reads "
            f"a handover writes a handover; this run's input is {input_kind!r} and its "
            f"target is {target_kind!r}"
        )
        self.input_kind = input_kind
        self.target_kind = target_kind
