"""An adapter checkpoints each step, so every value here is written down and read back:
anything added to one of these types has to survive that round trip.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import NamedTuple, Protocol

from tz_ps_models import FailureReason, NetworkRef, Outcome, VersionId

from tz_ps_ports.network_handover import NetworkHandoverRecord


class SolveTask(NamedTuple):
    job_id: str
    network: NetworkRef
    params: Mapping[str, object]
    attempt: int


class SolveAttempt(NamedTuple):
    outcome: Outcome

    handover: NetworkHandoverRecord | None = None
    """Where the solve wrote its work, as keys and never as a live store: an adapter
    writes this down and reads it back. ``None`` when a solve failed before it wrote
    anything. A publish that runs again rebuilds the handover with ``build_from_record``."""


class Published(NamedTuple):
    outcome: Outcome
    output_version_id: VersionId | None

    @property
    def is_storage_failure(self) -> bool:
        return self.outcome.failure_reason is FailureReason.STORAGE_ERROR


class SolveSteps(Protocol):
    """Satisfied structurally by ``tz_ps_runner.LocalSolveWorker``."""

    def solve(self, task: SolveTask) -> SolveAttempt:
        """Solve, and report the outcome rather than raising it.

        Raise ``TransientSolveError`` and nothing else: the caller owns that retry, and
        a recorded outcome would make the job terminal.
        """
        ...

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        """Store the results, and report a storage failure rather than raising it."""
        ...

    def record_outcome(self, job_id: str, published: Published) -> None:
        """Report the outcome, and only then delete anything the publish still needs."""
        ...

    def cancel(self, job_id: str) -> None:
        """Ask the job's solve to stop. Not a step: nothing about it is written down, and it
        must not raise for a job that is not solving here."""
        ...
