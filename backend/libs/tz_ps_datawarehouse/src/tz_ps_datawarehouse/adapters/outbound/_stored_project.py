from datetime import datetime

from pydantic import BaseModel, ConfigDict
from tz_ps_models import ProjectModel, ProjectRecord


class StoredProject(BaseModel):
    """The shape of a project file on disk."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: ProjectModel
    created_at: datetime
    updated_at: datetime

    def build_record(self) -> ProjectRecord:
        return ProjectRecord(
            project=self.project, created_at=self.created_at, updated_at=self.updated_at
        )
