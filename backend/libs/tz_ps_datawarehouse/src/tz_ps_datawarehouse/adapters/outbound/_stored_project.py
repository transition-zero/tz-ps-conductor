from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRecord, ProjectModel, ProjectRecord


@dataclass(frozen=True)
class ProjectTally:
    network_count: int
    newest_updated_at: datetime


class StoredProject(BaseModel):
    """The shape of a project file on disk."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime

    def build_record(self, tally: ProjectTally | None) -> ProjectRecord:
        """``None`` is a project with no networks."""
        network_count = 0 if tally is None else tally.network_count
        newest = self.updated_at if tally is None else tally.newest_updated_at
        return ProjectRecord(
            project=self.project,
            created_at=self.created_at,
            updated_at=self.updated_at,
            network_count=network_count,
            last_updated_at=max(self.updated_at, newest),
        )


def build_project_tallies(records: Iterable[NetworkRecord]) -> dict[str, ProjectTally]:
    tallies: dict[str, ProjectTally] = {}
    for record in records:
        held = tallies.get(record.key.project)
        updated_at = record.version.created_at
        if held is None:
            tallies[record.key.project] = ProjectTally(1, updated_at)
        else:
            tallies[record.key.project] = ProjectTally(
                held.network_count + 1, max(held.newest_updated_at, updated_at)
            )
    return tallies
