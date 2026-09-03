"""ProjectWarehouse logic shared by both adapters: identical once each has its
own ``exists`` check and its own NetworkWarehouse collaborator to delegate to.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Protocol

from tz_ps_models import NetworkKey, NetworkModel, NetworkRecord, ProjectModel, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import project_name
from tz_ps_datawarehouse.errors import ProjectNotFoundError


class _NetworkStore(Protocol):
    def _insert(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo: ...

    # Annotated list[...], so it must sit above def list below - see NetworkWarehouse.
    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]: ...

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]: ...


def require_existing_project(
    exists: Callable[[str], bool], project: str | ProjectModel, *, log: logging.Logger
) -> str:
    name = project_name(project)
    if not exists(name):
        log_and_raise(log, ProjectNotFoundError(name))
    return name


def add_network_to(
    exists: Callable[[str], bool],
    networks: _NetworkStore,
    network: NetworkModel,
    *,
    title: str,
    description: str,
    log: logging.Logger,
) -> VersionInfo:
    if not exists(network.project_name):
        log_and_raise(log, ProjectNotFoundError(network.project_name))
    return networks._insert(network, title=title, description=description)
