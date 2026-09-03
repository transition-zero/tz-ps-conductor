from __future__ import annotations

import logging
import shutil
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import DuckdbLimits, RunStore
from tz_ps_ports import SeriesDestination

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HandoverSpace:
    """One directory per job attempt, under the storage root.

    The location is derived from the job id and the attempt number and from nothing
    else. A uuid or a timestamp in the path would make a replayed publish read a
    directory the solve never wrote to, which is also why this is not a temporary
    directory: it has to outlive the process that wrote it.
    """

    root: Path
    limits: DuckdbLimits

    @classmethod
    def under(cls, root: Path) -> HandoverSpace:
        return cls(root, DuckdbLimits.under(root))

    def destination_for(self, job_id: str, attempt: int) -> SeriesDestination:
        return SeriesDestination(
            location=self.root / str(job_id) / str(attempt),
            memory_limit_bytes=self.limits.memory_limit_bytes,
            temp_directory=self.limits.temp_directory,
        )

    def discard(self, job_id: str) -> None:
        shutil.rmtree(self.root / str(job_id), ignore_errors=True)

    def job_ids(self) -> list[str]:
        if not self.root.is_dir():
            return []
        return sorted(each.name for each in self.root.iterdir() if each.is_dir())


def discard_orphan_handovers(space: HandoverSpace, store: RunStore) -> list[str]:
    """Do not add an age to this test: what survives a crash is a handover whose
    workflow is still to be recovered, and a timer would delete it out from under the
    replay."""
    orphans = [job_id for job_id in space.job_ids() if not store.job_exists(job_id)]
    for job_id in orphans:
        space.discard(job_id)
    if orphans:
        logger.info("deleted %d handover(s) whose job is gone", len(orphans))
    return orphans
