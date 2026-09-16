"""``Project.create``/``get`` use the shared warehouse. A caller with its own goes
through ``Project.using(warehouse)``."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse import NetworkNotFoundError, VersionNotFoundError, Warehouse
from tz_ps_models import (
    NetworkKey,
    NetworkRecord,
    NetworkStatus,
    NetworkSummary,
    NetworkVersion,
    ProjectModel,
    VersionId,
    VersionInfo,
)

from tz_ps_composer.dependencies import get_warehouse
from tz_ps_composer.errors import NetworkNotSolvedError, ProjectMismatchError
from tz_ps_composer.network import Network


def _validate_one_selection(
    version_id: VersionId | None, run_id: str | None, parent_version_id: VersionId | None
) -> None:
    """``version_id`` addresses one version and the others search for one, so giving
    both is a contradiction rather than a narrowing."""
    if version_id is not None and (run_id is not None or parent_version_id is not None):
        raise ValueError(
            "version_id addresses one version; run_id and parent_version_id search for one"
        )


class Project:
    _model: ProjectModel
    _warehouse: Warehouse

    def __init__(self, model: ProjectModel, warehouse: Warehouse) -> None:
        """Internal - use Project.create() or Project.get()."""
        self._model = model
        self._warehouse = warehouse

    @classmethod
    def using(cls, warehouse: Warehouse) -> ProjectFactory:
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

    def network_summary(self, name: str, *, version_id: VersionId | None = None) -> NetworkSummary:
        return self._warehouse.networks.get_summary(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )

    def list_versions(
        self,
        name: str,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        """This network's versions, oldest first, narrowed by whichever filters are
        given. Metadata only, so it stays cheap on a network with a year of results."""
        return self._warehouse.networks.list_versions(
            NetworkKey(project=self.name, name=name),
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    def network_version(self, name: str, *, version_id: VersionId | None = None) -> NetworkVersion:
        return self._warehouse.networks.get_version(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )

    def load_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        return self._network_from(self._warehouse.networks.get_version(key, version_id=version_id))

    def _network_from(self, stored: NetworkVersion) -> Network:
        network = Network.load_model(stored.network)
        network.project_name = self.name
        network._record_saved_version(stored.version)
        # So network.save() writes back through the warehouse it was loaded from.
        network._bind_warehouse(self._warehouse)
        return network

    def get_results(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        status: NetworkStatus = NetworkStatus.SUCCEEDED,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> Network:
        """The solved network: the most recent solve carrying ``status`` by default, not
        the current version, which may be an input a person edited since.

        ``version_id`` addresses one version and asserts it carries ``status``; the other
        filters search. Raises NetworkNotSolvedError when nothing answers.
        """
        _validate_one_selection(version_id, run_id, parent_version_id)
        key = NetworkKey(project=self.name, name=name)
        if version_id is not None:
            stored = self._warehouse.networks.get_version(key, version_id=version_id)
            self._validate_solved(name, stored.version, status)
            return self._network_from(stored)
        found = self._results_info(
            name, status=status, run_id=run_id, parent_version_id=parent_version_id
        )
        return self._network_from(
            self._warehouse.networks.get_version(key, version_id=found.version_id)
        )

    def has_results(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        status: NetworkStatus = NetworkStatus.SUCCEEDED,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> bool:
        """Whether ``get_results`` would answer. Never raises for a network or version
        that is absent; still raises ValueError for a contradictory selection, the same
        programming error ``get_results`` refuses."""
        _validate_one_selection(version_id, run_id, parent_version_id)
        try:
            if version_id is not None:
                summary = self.network_summary(name, version_id=version_id)
                self._validate_solved(name, summary.version, status)
            else:
                self._results_info(
                    name, status=status, run_id=run_id, parent_version_id=parent_version_id
                )
        except (NetworkNotSolvedError, NetworkNotFoundError, VersionNotFoundError):
            return False
        return True

    def _results_info(
        self,
        name: str,
        *,
        status: NetworkStatus,
        run_id: str | None,
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        found = self.list_versions(
            name, status=status, run_id=run_id, parent_version_id=parent_version_id
        )
        if not found:
            # The newest version, not the current one: a solve that did not succeed
            # authors a version without advancing current, and its status is what says
            # why there are no results to report.
            newest = self.list_versions(name)[-1]
            raise NetworkNotSolvedError(self.name, name, newest.status.value)
        return found[-1]

    def _validate_solved(self, name: str, info: VersionInfo, status: NetworkStatus) -> None:
        if info.status is status:
            return
        remedy = (
            f"Version {info.version_id} was saved, not solved; pass "
            f"parent_version_id={info.version_id} for the solve that ran against it."
            if info.authoring_run_id is None
            else ""
        )
        raise NetworkNotSolvedError(self.name, name, info.status.value, remedy=remedy)

    def file_network(self, network: Network, *, title: str) -> VersionInfo:
        """Save as a further version of whatever is already filed under this name."""
        return self._saved(network, title=title, parent_version_id=self._filed_version(network))

    def _filed_version(self, network: Network) -> VersionId | None:
        if network.version is not None:
            return network.version
        key = NetworkKey(project=self.name, name=network.name)
        if not self._warehouse.networks.exists(key):
            return None
        return self._warehouse.networks.get_record(key).current_version.version_id

    def save_network(self, network: Network, *, title: str, description: str = "") -> VersionInfo:
        return self._saved(
            network, title=title, description=description, parent_version_id=network.version
        )

    def _saved(
        self,
        network: Network,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        if network.project_name not in ("", self.name):
            raise ProjectMismatchError(
                f"network belongs to project {network.project_name!r}, not {self.name!r}"
            )

        was_unassigned = network.project_name == ""
        if was_unassigned:
            network.project_name = self.name

        try:
            info = self._write(
                network, title=title, description=description, parent_version_id=parent_version_id
            )
        except Exception:
            if was_unassigned:
                network.project_name = ""
            raise

        network._record_saved_version(info)
        network._bind_warehouse(self._warehouse)
        return info

    def _write(
        self,
        network: Network,
        *,
        title: str,
        description: str,
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        if parent_version_id is None:
            return self._warehouse.networks.add(network.model, title, description=description)
        return self._warehouse.networks.update(
            network.model, title, description=description, parent_version_id=parent_version_id
        )


@dataclass(frozen=True)
class ProjectFactory:
    """Builds Projects against one warehouse, so no method has to resolve one."""

    warehouse: Warehouse

    def create(self, name: str, description: str = "") -> Project:
        model = ProjectModel(name=name, description=description)
        self.warehouse.projects.create(model)
        return Project(model, self.warehouse)

    def get(self, name: str) -> Project:
        return Project(self.warehouse.projects.get(name), self.warehouse)
