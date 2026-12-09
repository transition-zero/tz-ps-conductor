from __future__ import annotations

from dataclasses import dataclass, field

from tz_ps_ports import ScheduledJobSubmitter


@dataclass
class RecordingJobSubmitter(ScheduledJobSubmitter):
    submitted: list[str] = field(default_factory=list)

    def submit_scheduled_job(self, name: str) -> None:
        self.submitted.append(name)
