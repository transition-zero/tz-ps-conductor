from __future__ import annotations

from contextlib import suppress

from tz_ps_datawarehouse.errors import ProjectHasNetworksError, ProjectNotFoundError
from tz_ps_datawarehouse.warehouse import RESERVED_PROJECT, ProjectWarehouse


def discard_an_empty_unassigned_project(projects: ProjectWarehouse) -> None:
    """The delete takes no cascade, so it checks for networks under the project's lock and
    leaves a project that another process has written a network into meanwhile."""
    # shortcut: goes when frontend/ is removed and nothing writes into the empty-name project.
    if projects.exists(RESERVED_PROJECT):
        with suppress(ProjectHasNetworksError, ProjectNotFoundError):
            projects.delete(RESERVED_PROJECT)
