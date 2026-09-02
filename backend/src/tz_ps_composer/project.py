"""``Project.create``/``get`` use the shared warehouse. A caller with its own goes
through ``Project.using(warehouse)``."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse import NetworkSave
from tz_ps_models import NetworkKey, NetworkRecord, ProjectModel, VersionId, VersionInfo

from tz_ps_composer.dependencies import ComposerWarehouse, get_warehouse
from tz_ps_composer.errors import ProjectMismatchError
from tz_ps_composer.network import Network


class Project:
    _model: ProjectModel
    _warehouse: ComposerWarehouse

    def __init__(self, model: ProjectModel, warehouse: ComposerWarehouse) -> None:
        """Internal - use Project.create() or Project.get()."""
        self._model = model
        self._warehouse = warehouse

    @classmethod
    def using(cls, warehouse: ComposerWarehouse) -> ProjectFactory:
        return ProjectFactory(warehouse)

    @classmethod
    def create(cls, name: str, description: str = "") -> Project:
        return ProjectFactory(get_warehouse()).create(name, description)

    @classmethod
    def get(cls, name: str) -> Project:
        return ProjectFactory(get_warehouse()).get(name)

    @property
    def name(self) -> str:
        return self._model.name

    @property
    def description(self) -> str:
        return self._model.description

    def list_networks(self) -> list[NetworkKey]:
        return self._warehouse.projects.list_networks(self.name)

    def network_record(self, name: str) -> NetworkRecord:
        """One of this project's networks as stored, without loading its components."""
        return self._warehouse.networks.get_record(NetworkKey(project=self.name, name=name))

    def network_records(self) -> list[NetworkRecord]:
        return self._warehouse.projects.list_network_records(self.name)

    def load_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_version(key, version_id=version_id)
        network = Network.load_model(stored.network)
        network.project_name = self.name
        network._record_saved_version(stored.version.version_id)
        # So network.save() writes back through the warehouse it was loaded from.
        network._bind_warehouse(self._warehouse)
        return network

    def file_network(self, network: Network, *, title: str) -> VersionInfo:
        """Save as a further version of whatever is already filed under this name."""
        key = NetworkKey(project=self.name, name=network.name)
        if network.version is not None or not self._warehouse.networks.exists(key):
            return self.save_network(network, title=title)
        network._record_saved_version(
            self._warehouse.networks.get_record(key).current_version.version_id
        )
        try:
            return self.save_network(network, title=title)
        except Exception:
            # save_network puts project_name back when the write fails, and the version
            # borrowed off the record has to go back with it: left behind, the caller's
            # network claims a version holding something it never wrote, and its next
            # save updates against that version instead of creating.
            network._record_saved_version(None)
            raise

    def save_network(self, network: Network, *, title: str, description: str = "") -> VersionInfo:
        if network.project_name not in ("", self.name):
            raise ProjectMismatchError(
                f"network belongs to project {network.project_name!r}, not {self.name!r}"
            )

        was_unassigned = network.project_name == ""
        if was_unassigned:
            network.project_name = self.name

        try:
            info = self._write(network, title=title, description=description)
        except Exception:
            if was_unassigned:
                network.project_name = ""
            raise

        network._record_saved_version(info.version_id)
        network._bind_warehouse(self._warehouse)
        return info

    def _write(self, network: Network, *, title: str, description: str) -> VersionInfo:
        if network.version is None:
            return self._warehouse.projects.add_network(
                network.model, title=title, description=description
            )
        return self._warehouse.networks.update(
            NetworkSave(
                network=network.model,
                title=title,
                description=description,
                parent_version_id=network.version,
            )
        )


@dataclass(frozen=True)
class ProjectFactory:
    """Builds Projects against one warehouse, so no method has to resolve one."""

    warehouse: ComposerWarehouse

    def create(self, name: str, description: str = "") -> Project:
        model = ProjectModel(name=name, description=description)
        self.warehouse.projects.create(model)
        return Project(model, self.warehouse)

    def get(self, name: str) -> Project:
        return Project(self.warehouse.projects.get(name), self.warehouse)
