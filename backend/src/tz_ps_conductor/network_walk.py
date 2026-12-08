"""How a backfill pass reaches every stored version: the measures job and the figures job
walk the same way."""

from __future__ import annotations

import logging
from collections.abc import Iterator

from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_models import NetworkKey, NetworkStatus, VersionId

logger = logging.getLogger(__name__)


def iterate_network_keys(projects: ProjectWarehouse) -> Iterator[NetworkKey]:
    for project in _list_project_names(projects):
        # A project the pass listed can be gone before it reads that project's networks,
        # and one missing project must not cost the pass the rest.
        try:
            held = projects.list_network_records(project)
        except Exception:
            logger.warning("could not list the networks of project %r", project, exc_info=True)
            continue
        for summary in held:
            yield summary.key


def list_version_ids(networks: NetworkWarehouse, key: NetworkKey) -> list[VersionId]:
    return [version.version_id for version in networks.list_versions(key)]


def list_succeeded_version_ids(networks: NetworkWarehouse, key: NetworkKey) -> list[VersionId]:
    """The versions that hold results. No adapter pushes the filter into its own query, so
    this costs the same listing and saves reading the record of every other version."""
    return [
        version.version_id
        for version in networks.list_versions(key, status=NetworkStatus.SUCCEEDED)
    ]


def _list_project_names(projects: ProjectWarehouse) -> list[str]:
    return [record.project.name for record in projects.list()]
