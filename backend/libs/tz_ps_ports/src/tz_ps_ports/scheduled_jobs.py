from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Protocol

MAX_PARTS_PER_FIRING: Final = 100
"""How many parts a runner runs for one firing of a schedule; the schedule's next firing
takes what is left. A job that paces itself over a firing closes its own window at this
count, because no part of that firing answers False."""


@dataclass(frozen=True)
class ScheduledJob:
    name: str
    cron: str
    """Six fields, seconds first: ``"0 */5 * * * *"`` runs at the start of every fifth minute."""
    is_due_at_start: bool = False
    """True runs the job once when the process starts, as well as on its cron."""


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
