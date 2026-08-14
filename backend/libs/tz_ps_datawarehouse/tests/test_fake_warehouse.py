"""Exercises the NetworkWarehouse and ProjectWarehouse contracts through
in-memory fakes.

FakeNetworkWarehouse and FakeProjectWarehouse are test-only scaffolding to
prove the Protocols' method signatures and semantics are actually usable
end-to-end; they are not real adapters. See test_json_warehouse.py for the
real (JSON-file, no version history yet) adapter's own contract tests.
"""

from __future__ import annotations

from datetime import datetime
from itertools import count

import pytest
from tz_ps_datawarehouse import (
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkWarehouse,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectWarehouse,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_models import (
    ComponentModel,
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkVersion,
    ProjectModel,
    VersionId,
    VersionInfo,
)


def _project_name(project: str | ProjectModel) -> str:
    if isinstance(project, str):
        return project
    if isinstance(project, ProjectModel):
        return project.name
    raise TypeError(f"project must be a str or ProjectModel, not {type(project)}")


class FakeProjectWarehouse(ProjectWarehouse):
    """In-memory fake for ProjectWarehouse. ``networks`` is wired in after
    construction (see the ``warehouse`` fixture) so this fake can create and
    query networks, and enforce the "no networks left" precondition on
    delete(), without either fake needing a fully-built instance of the
    other before it exists itself."""

    def __init__(self) -> None:
        self._records: dict[str, ProjectModel] = {}
        self.networks: FakeNetworkWarehouse | None = None

    def create(self, project: ProjectModel) -> None:
        if project.name in self._records:
            raise ProjectAlreadyExistsError(project.name)
        self._records[project.name] = project

    def update(self, project: ProjectModel) -> None:
        if project.name not in self._records:
            raise UnknownProjectError(project.name)
        self._records[project.name] = project

    def get(self, name: str) -> ProjectModel:
        try:
            return self._records[name]
        except KeyError:
            raise UnknownProjectError(name) from None

    def delete(self, name: str) -> None:
        if name not in self._records:
            raise UnknownProjectError(name)
        if self.networks is not None:
            remaining = self.networks.list(name)
            if remaining:
                raise ProjectHasNetworksError(name, len(remaining))
        del self._records[name]

    def exists(self, name: str) -> bool:
        return name in self._records

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        if not self.exists(network.project_name):
            raise UnknownProjectError(network.project_name)
        assert self.networks is not None
        return self.networks._insert(network, title=title, description=description)

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = _project_name(project)
        if name not in self._records:
            raise UnknownProjectError(name)
        assert self.networks is not None
        return self.networks.list(name)

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = _project_name(project)
        if name not in self._records:
            raise UnknownProjectError(name)
        assert self.networks is not None
        return self.networks.list_records(name)

    def list(self) -> list[ProjectModel]:
        return sorted(self._records.values(), key=lambda project: project.name)


class FakeNetworkWarehouse(NetworkWarehouse):
    def __init__(self) -> None:
        self._records: dict[NetworkKey, list[tuple[VersionInfo, NetworkModel]]] = {}
        self._ids = count(1)

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Insert the first version of a network record.

        Not part of the NetworkWarehouse Protocol: the only public entry
        point for creating a network is ProjectWarehouse.add_network(),
        which validates the project exists before delegating here.
        """
        key = network.network_key
        if key in self._records:
            raise NetworkAlreadyExistsError(key)
        info = self._version_info(1, title, description, parent_version_id=None)
        self._records[key] = [(info, network)]
        return info

    def update(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None = None,
    ) -> VersionInfo:
        key = network.network_key
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        if parent_version_id is None:
            parent_version_id = versions[-1][0].version_id
        elif not any(info.version_id == parent_version_id for info, _ in versions):
            raise UnknownVersionError(key, parent_version_id)
        info = self._version_info(
            len(versions) + 1, title, description, parent_version_id=parent_version_id
        )
        versions.append((info, network))
        return info

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        return self.get_version(key, version_id=version_id).network

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        if version_id is None:
            return NetworkVersion(network=versions[-1][1], version=versions[-1][0])
        for info, network in versions:
            if info.version_id == version_id:
                return NetworkVersion(network=network, version=info)
        raise UnknownVersionError(key, version_id)

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self.get(network.network_key, version_id=version_id)
        old_components = {c.component_key: c for c in stored.components}
        new_components = {c.component_key: c for c in network.components}
        added = tuple(c for key, c in new_components.items() if key not in old_components)
        removed = tuple(c for key, c in old_components.items() if key not in new_components)
        changed = tuple(
            (old_components[key], new_components[key])
            for key in old_components
            if key in new_components and old_components[key] != new_components[key]
        )
        return NetworkDiff(
            framework_name_changed=stored.framework_name != network.framework_name,
            timesteps_changed=stored.timesteps != network.timesteps,
            added_components=added,
            removed_components=removed,
            changed_components=changed,
        )

    def delete(self, key: NetworkKey) -> None:
        if key not in self._records:
            raise UnknownNetworkError(key)
        del self._records[key]

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        if not any(info.version_id == version_id for info, _ in versions):
            raise UnknownVersionError(key, version_id)
        derived = [info for info, _ in versions if info.parent_version_id == version_id]
        if derived:
            raise VersionHasDerivedVersionsError(key, version_id, len(derived))
        if len(versions) == 1:
            raise LastVersionError(key, version_id)
        versions[:] = [
            (info, network) for info, network in versions if info.version_id != version_id
        ]

    def exists(self, key: NetworkKey) -> bool:
        return key in self._records

    def get_record(self, key: NetworkKey) -> NetworkRecord:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        return self._record_of(key, versions)

    def _record_of(
        self, key: NetworkKey, versions: list[tuple[VersionInfo, NetworkModel]]
    ) -> NetworkRecord:
        return NetworkRecord(
            key=key,
            framework_name=versions[-1][1].framework_name,
            created_at=versions[0][0].created_at,
            current_version=versions[-1][0],
        )

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        return [info for info, _ in versions]

    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        return [self._record_of(key, self._records[key]) for key in self.list(project)]

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        if project is None:
            return list(self._records)
        name = _project_name(project)
        return [key for key in self._records if key.project == name]

    def _version_info(
        self,
        version_number: int,
        title: str,
        description: str,
        *,
        parent_version_id: VersionId | None,
    ) -> VersionInfo:
        from datetime import timedelta

        base = datetime(2026, 1, 1)
        return VersionInfo(
            version_id=VersionId(str(next(self._ids))),
            version_number=version_number,
            title=title,
            description=description,
            created_at=base + timedelta(days=version_number - 1),
            parent_version_id=parent_version_id,
        )


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _project(name: str = "acme", description: str = "") -> ProjectModel:
    return ProjectModel(name=name, description=description)


@pytest.fixture()
def project_warehouse() -> FakeProjectWarehouse:
    return FakeProjectWarehouse()


@pytest.fixture()
def warehouse(project_warehouse: FakeProjectWarehouse) -> FakeNetworkWarehouse:
    network_warehouse = FakeNetworkWarehouse()
    project_warehouse.networks = network_warehouse
    return network_warehouse


class TestUpdate:
    def test_update_appends_a_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="Initial version")
        info = warehouse.update(_network(), title="Adds a solar plant")
        assert info.version_number == 2
        assert info.title == "Adds a solar plant"

    def test_update_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.update(_network(), title="No such record")

    def test_update_defaults_parent_to_current_latest(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        second = warehouse.update(_network(), title="v2")
        assert second.parent_version_id == first.version_id

    def test_update_accepts_explicit_non_latest_parent(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        branch = warehouse.update(_network(), title="v2-branch", parent_version_id=first.version_id)
        assert branch.parent_version_id == first.version_id

    def test_update_unknown_parent_version_id_raises(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.update(_network(), title="v2", parent_version_id=VersionId("nope"))


class TestGet:
    def test_get_returns_latest_by_default(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        updated = _network()
        updated.set_components([])
        warehouse.update(updated, title="v2")
        result = warehouse.get(_network().network_key)
        assert result == updated

    def test_get_specific_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        result = warehouse.get(_network().network_key, version_id=first.version_id)
        assert result == _network()

    def test_get_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get(NetworkKey(project="acme", name="missing"))

    def test_get_unknown_version_raises(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.get(_network().network_key, version_id=VersionId("nope"))


class TestGetVersion:
    def test_reports_the_latest_version_alongside_the_network(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        second = warehouse.update(_network(), title="v2")
        stored = warehouse.get_version(_network().network_key)
        assert (stored.network, stored.version) == (_network(), second)

    def test_reports_the_version_a_named_id_names(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        stored = warehouse.get_version(_network().network_key, version_id=first.version_id)
        assert stored.version == first

    def test_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get_version(NetworkKey(project="acme", name="missing"))

    def test_unknown_version_raises(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.get_version(_network().network_key, version_id=VersionId("nope"))


class TestDiff:
    def test_no_differences(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        result = warehouse.diff(_network())
        assert result.framework_name_changed is False
        assert result.timesteps_changed is False
        assert result.added_components == ()
        assert result.removed_components == ()
        assert result.changed_components == ()

    def test_added_component(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        incoming = _network()
        bus = ComponentModel(name="bus_1", component_type="Bus")
        incoming.set_components([bus])
        result = warehouse.diff(incoming)
        assert result.added_components == (bus,)
        assert result.removed_components == ()
        assert result.changed_components == ()

    def test_removed_component(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        stored = _network()
        bus = ComponentModel(name="bus_1", component_type="Bus")
        stored.set_components([bus])
        project_warehouse.add_network(stored, title="v1")
        result = warehouse.diff(_network())
        assert result.added_components == ()
        assert result.removed_components == (bus,)
        assert result.changed_components == ()

    def test_changed_component(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        stored = _network()
        old_bus = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
        stored.set_components([old_bus])
        project_warehouse.add_network(stored, title="v1")
        incoming = _network()
        new_bus = ComponentModel(name="bus_1", component_type="Bus", v_nom=220.0)  # type: ignore[call-arg]
        incoming.set_components([new_bus])
        result = warehouse.diff(incoming)
        assert result.added_components == ()
        assert result.removed_components == ()
        assert result.changed_components == ((old_bus, new_bus),)

    def test_framework_name_and_timesteps_changed(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        incoming = NetworkModel(
            project_name="acme", name="baseline", framework_name="pypsa", timesteps=("t1",)
        )
        result = warehouse.diff(incoming)
        assert result.timesteps_changed is True
        assert result.framework_name_changed is False

    def test_diff_against_specific_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        updated = _network()
        bus = ComponentModel(name="bus_1", component_type="Bus")
        updated.set_components([bus])
        warehouse.update(updated, title="v2")
        result = warehouse.diff(_network(), version_id=first.version_id)
        # against the latest (which now has `bus`), this would show up as removed;
        # asserting it's absent proves the diff used the specific first version.
        assert result.removed_components == ()

    def test_diff_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.diff(_network())

    def test_diff_unknown_version_raises(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.diff(_network(), version_id=VersionId("nope"))


class TestDelete:
    def test_delete_removes_the_record(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        warehouse.delete(_network().network_key)
        assert not warehouse.exists(_network().network_key)

    def test_delete_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.delete(_network().network_key)


class TestDeleteVersion:
    def test_deletes_a_leaf_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        second = warehouse.update(_network(), title="v2")
        warehouse.delete_version(_network().network_key, second.version_id)
        versions = warehouse.get_history(_network().network_key)
        assert [v.version_id for v in versions] == [first.version_id]

    def test_rejects_version_with_derived_versions(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        with pytest.raises(VersionHasDerivedVersionsError):
            warehouse.delete_version(_network().network_key, first.version_id)

    def test_deleting_one_branch_leaf_leaves_parent_blocked_by_the_other(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        second = warehouse.update(_network(), title="v2", parent_version_id=first.version_id)
        warehouse.update(_network(), title="v2-branch", parent_version_id=first.version_id)
        key = _network().network_key
        warehouse.delete_version(key, second.version_id)
        with pytest.raises(VersionHasDerivedVersionsError):
            warehouse.delete_version(key, first.version_id)

    def test_rejects_deleting_the_last_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(LastVersionError):
            warehouse.delete_version(_network().network_key, first.version_id)

    def test_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.delete_version(_network().network_key, VersionId("v1"))

    def test_unknown_version_raises(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.delete_version(_network().network_key, VersionId("nope"))


class TestExists:
    def test_false_when_absent(self, warehouse: FakeNetworkWarehouse) -> None:
        assert not warehouse.exists(_network().network_key)

    def test_true_when_present(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        assert warehouse.exists(_network().network_key)


class TestListing:
    def test_list_scoped_to_project(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        project_warehouse.add_network(_network(project="acme", name="a"), title="v1")
        project_warehouse.add_network(_network(project="acme", name="b"), title="v1")
        project_warehouse.add_network(_network(project="beta", name="c"), title="v1")
        assert set(warehouse.list("acme")) == {
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="acme", name="b"),
        }

    def test_list_scoped_to_project_model(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.add_network(_network(project="acme", name="a"), title="v1")
        assert set(warehouse.list(_project(name="acme"))) == {
            NetworkKey(project="acme", name="a"),
        }

    def test_list_with_no_filter_returns_every_project(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        project_warehouse.add_network(_network(project="acme", name="a"), title="v1")
        project_warehouse.add_network(_network(project="beta", name="c"), title="v1")
        assert set(warehouse.list()) == {
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="beta", name="c"),
        }

    def test_list_rejects_invalid_project_type(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(TypeError):
            warehouse.list(project=123)  # type: ignore[arg-type]

    def test_list_versions_oldest_first(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        warehouse.update(_network(), title="v3")
        versions = warehouse.get_history(_network().network_key)
        assert [v.title for v in versions] == ["v1", "v2", "v3"]
        assert [v.version_number for v in versions] == [1, 2, 3]

    def test_list_versions_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get_history(_network().network_key)


class TestProjectCreate:
    def test_create_stores_the_project(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme").description == "Acme's networks"

    def test_create_twice_raises_already_exists(
        self, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.create(_project())


class TestProjectUpdate:
    def test_update_changes_description(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Original"))
        project_warehouse.update(_project(description="Updated"))
        assert project_warehouse.get("acme").description == "Updated"

    def test_update_unknown_project_raises(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.update(_project())


class TestProjectGet:
    def test_get_returns_the_record(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme") == _project(description="Acme's networks")

    def test_get_unknown_project_raises(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.get("acme")


class TestProjectDelete:
    def test_delete_removes_the_record(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project())
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")

    def test_delete_unknown_project_raises(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.delete("acme")

    def test_delete_refuses_when_networks_exist(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")

    def test_delete_succeeds_after_networks_removed(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        warehouse.delete(_network().network_key)
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")


class TestProjectExists:
    def test_false_when_absent(self, project_warehouse: FakeProjectWarehouse) -> None:
        assert not project_warehouse.exists("acme")

    def test_true_when_present(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project())
        assert project_warehouse.exists("acme")


class TestProjectListing:
    def test_list_returns_all_known_projects(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        assert [p.name for p in project_warehouse.list()] == ["acme", "beta"]

    def test_list_is_sorted_by_name(self, project_warehouse: FakeProjectWarehouse) -> None:
        project_warehouse.create(_project(name="zeta"))
        project_warehouse.create(_project(name="acme"))
        assert [p.name for p in project_warehouse.list()] == ["acme", "zeta"]


class TestProjectAddNetwork:
    def test_returns_first_version(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = project_warehouse.add_network(_network(), title="Initial version")
        assert info.version_number == 1
        assert info.title == "Initial version"

    def test_rejects_unknown_project(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.add_network(_network(project="nonexistent"), title="Initial version")

    def test_twice_raises_already_exists(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="Initial version")
        with pytest.raises(NetworkAlreadyExistsError):
            project_warehouse.add_network(_network(), title="Second attempt")

    def test_has_no_parent(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = project_warehouse.add_network(_network(), title="Initial version")
        assert info.parent_version_id is None


class TestProjectListNetworks:
    def test_lists_networks_by_project_name(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.add_network(_network(project="acme", name="a"), title="v1")
        assert project_warehouse.list_networks("acme") == [NetworkKey(project="acme", name="a")]

    def test_lists_networks_by_project_model(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project = _project(name="acme")
        project_warehouse.create(project)
        project_warehouse.add_network(_network(project="acme", name="a"), title="v1")
        assert project_warehouse.list_networks(project) == [NetworkKey(project="acme", name="a")]

    def test_unknown_project_raises(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.list_networks("ghost")

    def test_rejects_invalid_project_type(self, project_warehouse: FakeProjectWarehouse) -> None:
        with pytest.raises(TypeError):
            project_warehouse.list_networks(123)  # type: ignore[arg-type]


class TestReferentialIntegrity:
    def test_network_create_requires_existing_project(
        self, project_warehouse: FakeProjectWarehouse
    ) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.add_network(_network(project="ghost"), title="v1")

    def test_network_create_succeeds_once_project_exists(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        assert warehouse.exists(_network().network_key)

    def test_project_delete_refuses_while_network_exists(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")

    def test_project_list_includes_projects_with_no_networks(
        self, warehouse: FakeNetworkWarehouse, project_warehouse: FakeProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="empty"))
        assert warehouse.list("empty") == []
        assert [p.name for p in project_warehouse.list()] == ["empty"]
