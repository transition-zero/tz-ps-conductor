from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import DuckdbLimits
from tz_ps_ports import SeriesDestination


@dataclass(frozen=True)
class HandoverSpace:
    """The location is derived from the job id and from nothing else. A uuid or a
    timestamp in the path would make a replayed publish read a directory the solve
    never wrote to.
    """

    root: Path
    limits: DuckdbLimits

    @classmethod
    def under(cls, root: Path) -> HandoverSpace:
        return cls(root, DuckdbLimits.under(root))

    def destination_for(self, job_id: str) -> SeriesDestination:
        return SeriesDestination(
            location=self.root / str(job_id),
            memory_limit_bytes=self.limits.memory_limit_bytes,
            temp_directory=self.limits.temp_directory,
        )

    def discard(self, job_id: str) -> None:
        shutil.rmtree(self.root / str(job_id), ignore_errors=True)
