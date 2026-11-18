from __future__ import annotations

from tz_ps_composer import Project


class PythonProjectDriver:
    def has_project(self, project: str) -> None:
        Project.create(project)
