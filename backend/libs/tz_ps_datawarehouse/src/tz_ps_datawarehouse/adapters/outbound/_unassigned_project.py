from __future__ import annotations

from contextlib import suppress

from tz_ps_models import ProjectModel

from tz_ps_datawarehouse.errors import (
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import RESERVED_PROJECT, ProjectWarehouse, Warehouse


def discard_an_empty_unassigned_project(projects: ProjectWarehouse) -> None:
    """The delete takes no cascade, so it checks for networks and workflows under the
    project's lock and leaves a project that another process has written either into
    meanwhile. A refusal here must not reach the caller: this runs as the warehouse is
    built, so it would fail construction rather than leave a reserved project standing."""
    # shortcut: goes when frontend/ is removed and nothing writes into the empty-name project.
    if projects.exists(RESERVED_PROJECT):
        with suppress(ProjectHasNetworksError, ProjectHasWorkflowsError, ProjectNotFoundError):
            projects.delete(RESERVED_PROJECT)


def create_the_unassigned_project_if_it_holds_networks(warehouse: Warehouse) -> None:
    """A file warehouse that an earlier release wrote can hold networks under the empty name
    with no project record."""
    if not warehouse.projects.exists(RESERVED_PROJECT) and warehouse.networks.list(
        RESERVED_PROJECT
    ):
        with suppress(ProjectAlreadyExistsError):
            warehouse.projects.create(ProjectModel(name=RESERVED_PROJECT))
