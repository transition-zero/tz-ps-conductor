"""JSON-file ProjectWarehouse adapter: one JSON file per project, at
``<root>/projects/<name>.json``.

Shares its ``root`` with a JsonNetworkWarehouse passed in at construction
(``<root>/networks/...`` - see that module) - mirrors FakeProjectWarehouse's
``networks`` wiring, but via constructor injection rather than a
post-construction attribute, since real usage has no test-only
construction-order problem to route around.
"""

from __future__ import annotations

import logging
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, VersionInfo

from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    exists_with_exact_case,
    has_case_insensitive_clash,
    log_and_raise,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.errors import (
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownProjectError,
)

logger = logging.getLogger(__name__)


class JsonProjectWarehouse:
    def __init__(self, root: Path, networks: JsonNetworkWarehouse) -> None:
        self._root = root / "projects"
        self._networks = networks

    def _path_for(self, name: str) -> Path:
        return self._root / f"{project_segment(name)}.json"

    def _exists(self, path: Path) -> bool:
        """Whether ``path`` is stored, spelled exactly as asked for.

        Names are case-sensitive, so a case-insensitive filesystem must not
        answer a lookup for "acme" with a stored "Acme".
        """
        return exists_with_exact_case(path, below=self._root)

    def create(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        # A case-only clash is refused on every platform: a case-insensitive
        # filesystem can't hold both spellings, so the second would overwrite
        # the first.
        if self._exists(path) or has_case_insensitive_clash(path):
            log_and_raise(logger, ProjectAlreadyExistsError(project.name))
        atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("created project %r", project.name)

    def update(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        if not self._exists(path):
            log_and_raise(logger, UnknownProjectError(project.name))
        atomic_write(path, project.model_dump_json(indent=2) + "\n")
        logger.info("updated project %r", project.name)

    def get(self, name: str) -> ProjectModel:
        path = self._path_for(name)
        if not self._exists(path):
            if name == "":
                # "" is the reserved, always-existing "unassigned" project:
                # materialize it lazily rather than raising.
                model = ProjectModel(name="")
                atomic_write(path, model.model_dump_json(indent=2) + "\n")
                logger.info("materialized the reserved unassigned project")
                return model
            log_and_raise(logger, UnknownProjectError(name))
        logger.debug("read project %r", name)
        return ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))

    def delete(self, name: str) -> None:
        path = self._path_for(name)
        if not self._exists(path):
            log_and_raise(logger, UnknownProjectError(name))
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
        try:
            path = self._path_for(name)
        except ValueError:
            return False
        found = self._exists(path)
        logger.debug("exists check for project %r: %s", name, found)
        return found

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        if not self.exists(network.project_name):
            log_and_raise(logger, UnknownProjectError(network.project_name))
        return self._networks._insert(network, title=title, description=description)

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = project_name(project)
        if not self.exists(name):
            log_and_raise(logger, UnknownProjectError(name))
        return self._networks.list(name)

    def list(self) -> list[ProjectModel]:
        if not self._root.is_dir():
            logger.debug("listed projects: 0 found (no root dir)")
            return []
        projects = [
            ProjectModel.model_validate_json(file.read_text(encoding="utf-8"))
            for file in self._root.glob("*.json")
        ]
        sorted_projects = sorted(projects, key=lambda project: project.name)
        logger.debug("listed projects: %d found", len(sorted_projects))
        return sorted_projects
