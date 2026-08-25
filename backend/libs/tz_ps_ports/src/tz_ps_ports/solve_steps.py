"""The three steps an execution adapter drives, and what passes between them.

They are three rather than one because a solve can take an hour and a publish can fail
on a full disk. An adapter checkpoints each one, so a failed publish is retried against
the parquet the solve already wrote and the expensive step never runs again.

Every value here crosses a checkpoint, so all of it has to survive being written down
and read back.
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
    """One attempt at one solve.

    The network is named rather than carried: an adapter writes this down once per job,
    and a whole network written down per job is what that costs.
    """

    job_id: JobId
    network: NetworkRef
    params: Mapping[str, object]
    attempt: int


class SolveAttempt(NamedTuple):
    """What one attempt produced."""

    outcome: Outcome

    solved: NetworkModel | None
    """The network carrying the solve's scalars and statics, or None when it produced
    nothing. The per-timestep values are not here: they are in ``series``."""

    series: SolvedSeriesSet | None = None
    """Where the solve wrote its bulk series, or None for a solver that writes none."""


class Published(NamedTuple):
    """What the publish did, and what the record should therefore report."""

    outcome: Outcome
    output_version_id: VersionId | None

    is_storage_failure: bool = False
    """True when the warehouse refused a solve that had otherwise succeeded. A caller
    records this outcome and then raises, so another attempt can be asked for."""


class SolveSteps(Protocol):
    """Satisfied structurally by ``tz_ps_runner.LocalSolveWorker``."""

    def compute(self, task: SolveTask) -> SolveAttempt:
        """Solve, and report the outcome rather than raising it.

        Raise ``TransientSolveError`` and nothing else: the caller owns that retry, and
        a recorded outcome would make the job terminal.
        """
        ...

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        """Store the results, and report a storage failure rather than raising it.

        Whether to try again, and whether the run reads as a system failure, are the
        caller's decisions; an exception crossing this seam would answer both at once.
        """
        ...

    def record(self, job_id: JobId, published: Published) -> None:
        """Report the outcome, and only then delete anything the publish still needs."""
        ...
