from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Final, Protocol

MAX_PARTS_PER_FIRING: Final = 100
"""How many parts a runner runs for one firing of a schedule; the schedule's next firing
takes what is left. A job that paces itself over a firing closes its own window at this
count, because no part of that firing answers False."""


class JobSize(StrEnum):
    """How much memory a part of the job needs, which decides the queue a runner puts it
    on. SOLVE_SIZED names a job that starts a process as large as a solve. IN_PROCESS names
    a job that does its work on a thread of the process it runs in."""

    SOLVE_SIZED = "solve-sized"
    IN_PROCESS = "in-process"


@dataclass(frozen=True)
class ScheduledJob:
    name: str
    cron: str
    """Six fields, seconds first: ``"0 */5 * * * *"`` runs at the start of every fifth minute."""
    is_due_at_start: bool = False
    """True runs the job once when the process starts, as well as on its cron."""
    size: JobSize = JobSize.SOLVE_SIZED


class ScheduledJobs(Protocol):
    """The jobs a provider needs run on a schedule, reached by name, because a durable runner
    records the name and runs the job again after a restart. Any provider the composition
    root reaches can contribute jobs. A job name must be unique across every provider."""

    def list_scheduled_jobs(self) -> list[ScheduledJob]: ...

    def run_scheduled_job(self, name: str) -> bool:
        """Runs one bounded part of the job, so a stopped run loses only that part, and
        answers False once it found nothing left to do. A part that runs a second time does
        no harm. Raises UnknownScheduledJobError for a name ``list_scheduled_jobs`` does not
        answer."""
        ...


class ScheduledJobSubmitter(Protocol):
    """How work that leaves a job something to do asks for a firing now, rather than at the
    job's next cron time."""

    def submit_scheduled_job(self, name: str) -> None:
        """Starts a firing of the job off the caller's thread and returns. The firing only
        brings work forward, so an implementer that cannot start one logs it and returns,
        and a caller needs no guard."""
        ...
