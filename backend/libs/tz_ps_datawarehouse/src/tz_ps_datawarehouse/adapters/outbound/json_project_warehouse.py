"""JSON-file ProjectWarehouse adapter: one JSON file per project, at
``<root>/projects/<name-slug>.json``.

Shares its ``root`` with a JsonNetworkWarehouse passed in at construction
(``<root>/networks/...`` - see that module) - mirrors FakeProjectWarehouse's
``networks`` wiring, but via constructor injection rather than a
post-construction attribute, since real usage has no test-only
construction-order problem to route around.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkModel, NetworkRecord, ProjectModel, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_name,
    project_segment,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.errors import (
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownProjectError,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse

logger = logging.getLogger(__name__)


class JsonProjectWarehouse(ProjectWarehouse):
    def __init__(self, root: Path, networks: JsonNetworkWarehouse) -> None:
        self._root = root / "projects"
        self._networks = networks

    def _path_for(self, name: str) -> Path:
        return self._root / f"{project_segment(name)}.json"

    def create(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        # Held across the check and the write, or two concurrent creates both pass it.
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, ProjectAlreadyExistsError(project.name))
            atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("created project %r", project.name)

    @contextmanager
    def _existing(self, name: str) -> Iterator[Path]:
        """The project's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.

        The check belongs inside the lock: Path.exists answers False for a file a
        concurrent rename is replacing.
        """
        path = self._path_for(name)
        with record_lock(path):
            if not path.exists():
                log_and_raise(logger, UnknownProjectError(name))
            yield path

    def update(self, project: ProjectModel) -> None:
        with self._existing(project.name) as path:
            atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("updated project %r", project.name)

    def get(self, name: str) -> ProjectModel:
        path = self._path_for(name)
        with record_lock(path):
            if path.exists():
                logger.debug("read project %r", name)
                return self._read(path)
            if name != "":
                log_and_raise(logger, UnknownProjectError(name))
            return self._materialize_unassigned(path)

    def _materialize_unassigned(self, path: Path) -> ProjectModel:
        # The reserved "unassigned" project always exists, so a first read writes it
        # rather than raising.
        model = ProjectModel(name="")
        atomic_write(path, model.model_dump_json(indent=2) + "\n")
        logger.info("materialized the reserved unassigned project")
        return model

    def _read(self, path: Path) -> ProjectModel:
        """Every read of a project file passes through here, so a read takes the lock
        here and no caller can forget it; one already holding it re-enters.

        Do not hoist the lock out to the callers and leave an unlocked read body
        behind: that turns a guarantee the code makes into an obligation on every
        caller that nothing checks. A re-entry costs one path.resolve() and two
        counter increments.
        """
        with record_lock(path):
            return ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))

    def delete(self, name: str) -> None:
        # Takes a network record lock while holding this project's: nothing takes the
        # two in the other order, and reversing it here would deadlock against that.
        with self._existing(name) as path:
            remaining = self._networks.list(name)
            if remaining:
                log_and_raise(logger, ProjectHasNetworksError(name, len(remaining)))
            path.unlink()
        logger.info("deleted project %r", name)

    def exists(self, name: str) -> bool:
        if name == "":
            # The reserved "unassigned" project always exists by definition,
            # whether or not it has been materialized on disk yet.
            return True
        path = self._path_for(name)
        with record_lock(path):
            found = path.exists()
        logger.debug("exists check for project %r: %s", name, found)
        return found

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        if not self.exists(network.project_name):
            log_and_raise(logger, UnknownProjectError(network.project_name))
        return self._networks._insert(network, title=title, description=description)

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = self._require_existing(project)
        return self._networks.list(name)

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = self._require_existing(project)
        return self._networks.list_records(name)

    def _require_existing(self, project: str | ProjectModel) -> str:
        name = project_name(project)
        if not self.exists(name):
            log_and_raise(logger, UnknownProjectError(name))
        return name

    def list(self) -> list[ProjectModel]:
        if not self._root.is_dir():
            logger.debug("listed projects: 0 found (no root dir)")
            return []
        projects = [self._read(file) for file in self._root.glob("*.json")]
        sorted_projects = sorted(projects, key=lambda project: project.name)
        logger.debug("listed projects: %d found", len(sorted_projects))
        return sorted_projects
