"""Turning a git warehouse into a NON_VERSIONED one.

Deliberately a step someone takes, not something a write pays for. The git adapter
used to write both forms on every commit so a switch back would find records already
on disk; that made two writers of one fact, and they drifted three times before this
replaced them.

Needs git, because only git can read what a git warehouse holds. A deployment without
it has to install it to convert, which is the honest answer rather than a copy kept
warm for a switch that may never happen.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkVersion

from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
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
    since moved past.

    The converted record counts from one, because the warehouse it lands in counts its
    own saves. Carrying git's number over would claim a history that is not there."""


def convert_to_non_versioned(root: Path) -> ConversionReport:
    """Write every network's current version where the NON_VERSIONED backend reads it.

    The git refs are left alone. Converting is not deleting: the history stays for a
    switch forward, and removing it is a decision to take deliberately.

    Run twice and the second run overwrites the first, so a conversion can follow more
    work on git without being undone first.
    """
    source = _GitSide(root)
    destination = _JsonSide(root)
    projects = _carry_projects(source, destination)
    networks, dropped = _carry_networks(source, destination)
    logger.info(
        "converted %d project(s) and %d network(s); %d version(s) left in git",
        projects,
        networks,
        dropped,
    )
    return ConversionReport(projects=projects, networks=networks, dropped_versions=dropped)


@dataclass(frozen=True)
class _GitSide:
    root: Path

    @property
    def networks(self) -> GitJSONNetworkWarehouse:
        return GitJSONNetworkWarehouse(self.root)

    @property
    def projects(self) -> GitJSONProjectWarehouse:
        return GitJSONProjectWarehouse(self.root, self.networks)


@dataclass(frozen=True)
class _JsonSide:
    root: Path

    @property
    def networks(self) -> JsonNetworkWarehouse:
        return JsonNetworkWarehouse(self.root)

    @property
    def projects(self) -> JsonProjectWarehouse:
        return JsonProjectWarehouse(self.root, self.networks)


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
        _write_current(destination, key, stored)
        written += 1
    return written, dropped


def _write_current(destination: _JsonSide, key: NetworkKey, stored: NetworkVersion) -> None:
    """Create the network, or replace what a previous run left."""
    network = stored.network
    title = stored.version.title
    try:
        destination.projects.add_network(network, title=title)
    except NetworkAlreadyExistsError:
        current = destination.networks.get_record(key).current_version
        destination.networks.update(
            NetworkSave(network=network, title=title, parent_version_id=current.version_id)
        )
