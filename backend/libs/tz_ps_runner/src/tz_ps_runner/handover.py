"""Where a solve writes its bulk series before the warehouse takes them."""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import DuckdbLimits
from tz_ps_models import JobId
from tz_ps_ports import SeriesDestination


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
        """Only ever called once the results are published, so nothing that could still
        be published is deleted."""
        shutil.rmtree(self.root / str(job_id), ignore_errors=True)
