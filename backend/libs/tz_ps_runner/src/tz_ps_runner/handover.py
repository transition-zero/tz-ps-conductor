"""Where a solve writes its bulk series before the warehouse takes them."""

from __future__ import annotations

import logging
import shutil
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import DuckdbLimits, RunStore
from tz_ps_models import JobId
from tz_ps_ports import SeriesDestination

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HandoverSpace:
    """One directory per job attempt, under the storage root.

    The location is derived from the job id and the attempt number and from nothing
    else. A uuid or a timestamp in the path would make a replayed publish read a
    directory the solve never wrote to, which is also why this is not a temporary
    directory: a publish that failed leaves its handover here so a fixed bug can
    publish the work rather than solve it again.
    """

    root: Path
    limits: DuckdbLimits

    @classmethod
    def under(cls, root: Path) -> HandoverSpace:
        """The handover directory a deployment gets when it says nothing about DuckDB."""
        return cls(root, DuckdbLimits.under(root))

    def destination_for(self, job_id: JobId, attempt: int) -> SeriesDestination:
        return SeriesDestination(
            location=self.root / str(job_id) / str(attempt),
            memory_limit_bytes=self.limits.memory_limit_bytes,
            temp_directory=self.limits.temp_directory,
        )

    def discard(self, job_id: JobId) -> None:
        """Only ever called once the results are published, or once a person gives up on
        the run, so nothing that could still be published is deleted."""
        shutil.rmtree(self.root / str(job_id), ignore_errors=True)

    def job_ids(self) -> list[JobId]:
        """Every job holding a handover on disk."""
        if not self.root.is_dir():
            return []
        return sorted(JobId(each.name) for each in self.root.iterdir() if each.is_dir())


def discard_orphan_handovers(space: HandoverSpace, store: RunStore) -> list[JobId]:
    """Delete the handovers of jobs the store no longer holds.

    This collects garbage; it does not enforce a retention rule. Nothing is deleted for
    being old, because a handover a fixed bug could still publish must not disappear on
    a timer — only one whose job is gone entirely, as it is once its network is deleted.
    """
    orphans = [job_id for job_id in space.job_ids() if store.get_job(job_id) is None]
    for job_id in orphans:
        space.discard(job_id)
    if orphans:
        logger.info("deleted %d handover(s) whose job is gone", len(orphans))
    return orphans
