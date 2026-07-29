"""JSON-file ProjectWarehouse adapter: one JSON file per project, at
``<root>/projects/<name>.json``.

Shares its ``root`` with a JsonNetworkWarehouse passed in at construction
(``<root>/networks/...`` - see that module) - mirrors FakeProjectWarehouse's
``networks`` wiring, but via constructor injection rather than a
post-construction attribute, since real usage has no test-only
construction-order problem to route around.
"""

from __future__ import annotations

from pathlib import Path

from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, VersionInfo

from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.errors import (
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownProjectError,
)


class JsonProjectWarehouse:
    def __init__(self, root: Path, networks: JsonNetworkWarehouse) -> None:
        self._root = root / "projects"
        self._networks = networks

    def _path_for(self, name: str) -> Path:
        return self._root / f"{project_segment(name)}.json"

    def create(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        if path.exists():
            raise ProjectAlreadyExistsError(project.name)
        atomic_write(path, project.model_dump_json(indent=2) + "\n")

    def update(self, project: ProjectModel) -> None:
        path = self._path_for(project.name)
        if not path.exists():
            raise UnknownProjectError(project.name)
        atomic_write(path, project.model_dump_json(indent=2) + "\n")

    def get(self, name: str) -> ProjectModel:
        path = self._path_for(name)
        if not path.exists():
            if name == "":
                # "" is the reserved, always-existing "unassigned" project:
                # materialize it lazily rather than raising.
                model = ProjectModel(name="")
                atomic_write(path, model.model_dump_json(indent=2) + "\n")
                return model
            raise UnknownProjectError(name)
        return ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))

    def delete(self, name: str) -> None:
        path = self._path_for(name)
        if not path.exists():
            raise UnknownProjectError(name)
        remaining = self._networks.list(name)
        if remaining:
            raise ProjectHasNetworksError(name, len(remaining))
        path.unlink()

    def exists(self, name: str) -> bool:
        if name == "":
            # The reserved "unassigned" project always exists by definition,
            # whether or not it has been materialized on disk yet.
            return True
        try:
            path = self._path_for(name)
        except ValueError:
            return False
        return path.exists()

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        if not self.exists(network.project_name):
            raise UnknownProjectError(network.project_name)
        return self._networks._insert(network, title=title, description=description)

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = project_name(project)
        if not self.exists(name):
            raise UnknownProjectError(name)
        return self._networks.list(name)

    def list(self) -> list[ProjectModel]:
        if not self._root.is_dir():
            return []
        projects = [
            ProjectModel.model_validate_json(file.read_text(encoding="utf-8"))
            for file in self._root.glob("*.json")
        ]
        return sorted(projects, key=lambda project: project.name)
