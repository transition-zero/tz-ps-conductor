"""The three steps an execution adapter drives, and what passes between them.

An adapter checkpoints each step, so every value here is written down and read back:
anything added to one of these types has to survive that round trip.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import NamedTuple, Protocol

from tz_ps_models import (
    JobId,
    NetworkModel,
    NetworkRef,
    Outcome,
    SolvedSeriesSet,
    VersionId,
)


class SolveTask(NamedTuple):
    job_id: JobId
    network: NetworkRef
    params: Mapping[str, object]
    attempt: int


class SolveAttempt(NamedTuple):
    outcome: Outcome

    solved: NetworkModel | None
    """Carries the solve's scalars and statics only. The per-timestep values are not
    here: they are in ``series``."""

    series: SolvedSeriesSet | None = None


class Published(NamedTuple):
    outcome: Outcome
    output_version_id: VersionId | None

    is_storage_failure: bool = False
    """True only when the warehouse refused a solve that had otherwise succeeded."""


class SolveSteps(Protocol):
    """Satisfied structurally by ``tz_ps_runner.LocalSolveWorker``."""

    def compute(self, task: SolveTask) -> SolveAttempt:
        """Solve, and report the outcome rather than raising it.

        Raise ``TransientSolveError`` and nothing else: the caller owns that retry, and
        a recorded outcome would make the job terminal.
        """
        ...

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        """Store the results, and report a storage failure rather than raising it."""
        ...

    def record(self, job_id: JobId, published: Published) -> None:
        """Report the outcome, and only then delete anything the publish still needs."""
        ...
