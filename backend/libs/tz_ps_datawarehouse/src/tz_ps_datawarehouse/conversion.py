"""Turning a git warehouse into a NON_VERSIONED one.

Needs git, because only git can read what a git warehouse holds.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkVersion

from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
)
from tz_ps_datawarehouse.warehouse import NetworkSave

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ConversionReport:
    projects: int
    networks: int
    dropped_versions: int
    """Versions only git held. A NON_VERSIONED warehouse keeps the current one, so
    every earlier version is left behind — including a results version an edit has
    since moved past."""


def convert_to_non_versioned(
    root: Path, max_inline_length: int, limits: DuckdbLimits
) -> ConversionReport:
    """Write every network's current version where the NON_VERSIONED backend reads it.

    Run twice and the second run overwrites the first, so a conversion can follow more
    work on git without being undone first.
    """
    source = _GitSide.at(root, max_inline_length, limits)
    destination = _JsonSide.at(root, max_inline_length, limits)
    projects = _carry_projects(source, destination)
    networks, dropped = _carry_networks(source, destination)
    # A git warehouse sets the marker when its import scan runs, and the scan never
    # runs again once it is set. The records this wrote are what a return trip has to
    # import, so clearing it is what keeps that trip open.
    _git.delete_refs(root, [_git.ref_migrated()])
    logger.info(
        "converted %d project(s) and %d network(s); %d version(s) left in git",
        projects,
        networks,
        dropped,
    )
    return ConversionReport(projects=projects, networks=networks, dropped_versions=dropped)


@dataclass(frozen=True)
class _GitSide:
    networks: GitJSONNetworkWarehouse
    projects: GitJSONProjectWarehouse

    @classmethod
    def at(cls, root: Path, max_inline_length: int, limits: DuckdbLimits) -> _GitSide:
        """Built once, before the first JSON record is written.

        Constructing a git warehouse scans the root for loose JSON records and imports
        any it finds. Building one after the conversion has written its records would
        import those and set the ``migrated`` marker, which then hides from git every
        network the JSON adapter goes on to create.
        """
        networks = GitJSONNetworkWarehouse(root, max_inline_length, limits)
        return cls(networks, GitJSONProjectWarehouse(root, networks))


@dataclass(frozen=True)
class _JsonSide:
    networks: JsonNetworkWarehouse
    projects: JsonProjectWarehouse

    @classmethod
    def at(cls, root: Path, max_inline_length: int, limits: DuckdbLimits) -> _JsonSide:
        networks = JsonNetworkWarehouse(root, max_inline_length, limits)
        return cls(networks, JsonProjectWarehouse(root, networks))


def _carry_projects(source: _GitSide, destination: _JsonSide) -> int:
    written = 0
    for project in source.projects.list():
        try:
            destination.projects.create(project)
        except ProjectAlreadyExistsError:
            # A second run, or a project the JSON side already held.
            destination.projects.update(project)
        written += 1
    return written


def _carry_networks(source: _GitSide, destination: _JsonSide) -> tuple[int, int]:
    written = 0
    dropped = 0
    for key in source.networks.list():
        stored = source.networks.get_version(key)
        dropped += len(source.networks.get_history(key)) - 1
        _write_current(destination, key, stored, source.networks.get_record(key).created_at)
        written += 1
    return written, dropped


def _write_current(
    destination: _JsonSide, key: NetworkKey, stored: NetworkVersion, created_at: datetime
) -> None:
    network = stored.network
    title = stored.version.title
    try:
        # _insert rather than projects.add_network, which stamps the creation time as
        # now: created_at belongs to the record and must not move when it is carried
        # across. _carry_projects has already created every project this names.
        destination.networks._insert(network, title=title, created_at=created_at)
    except NetworkAlreadyExistsError:
        current = destination.networks.get_record(key).current_version
        destination.networks.update(
            NetworkSave(network=network, title=title, parent_version_id=current.version_id)
        )
