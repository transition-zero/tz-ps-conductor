from __future__ import annotations

from tz_ps_models import ProjectModel


def get_project_name(project: str | ProjectModel) -> str:
    """The project name, whether given as a str or a ProjectModel."""
    if isinstance(project, str):
        return project
    if isinstance(project, ProjectModel):
        return project.name
    raise TypeError(f"project must be a str or ProjectModel, not {type(project)}")
