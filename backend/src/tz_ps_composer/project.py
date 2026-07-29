"""Project: the primary entry point for creating/loading networks through
the config-driven composer warehouse (see warehouse.py)."""

from __future__ import annotations

from tz_ps_models import NetworkKey, ProjectModel, VersionId, VersionInfo

from tz_ps_composer.network import Network
from tz_ps_composer.warehouse import warehouse


class Project:
    _model: ProjectModel

    def __init__(self, model: ProjectModel) -> None:
        """Internal - use Project.create() or Project.get()."""
        self._model = model

    @classmethod
    def create(cls, name: str, description: str = "") -> Project:
        model = ProjectModel(name=name, description=description)
        warehouse.projects.create(model)
        return cls(model)

    @classmethod
    def get(cls, name: str) -> Project:
        return cls(warehouse.projects.get(name))

    @property
    def name(self) -> str:
        return self._model.name

    @property
    def description(self) -> str:
        return self._model.description

    def list_networks(self) -> list[NetworkKey]:
        return warehouse.projects.list_networks(self.name)

    def load_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        model = warehouse.networks.get(key, version_id=version_id)
        resolved_id = (
            version_id
            if version_id is not None
            else warehouse.networks.get_history(key)[-1].version_id
        )
        network = Network.load_model(model)
        network.project_name = self.name
        network._version = resolved_id
        return network

    def save_network(self, network: Network, *, title: str, description: str = "") -> VersionInfo:
        if network.project_name not in ("", self.name):
            raise ValueError(
                f"network belongs to project {network.project_name!r}, not {self.name!r}"
            )

        was_unassigned = network.project_name == ""
        if was_unassigned:
            network.project_name = self.name

        try:
            if network.version is None:
                info = warehouse.projects.add_network(
                    network._model, title=title, description=description
                )
            else:
                info = warehouse.networks.update(
                    network._model,
                    title=title,
                    description=description,
                    parent_version_id=network.version,
                )
        except Exception:
            if was_unassigned:
                network.project_name = ""
            raise

        network._version = info.version_id
        return info
