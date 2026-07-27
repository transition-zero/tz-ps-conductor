"""Exercises the NetworkWarehouse contract through an in-memory fake.

FakeNetworkWarehouse is test-only scaffolding to prove the Protocol's method
signatures and semantics are actually usable end-to-end; it is not a real
adapter (the JSON/git-backed one lands in a later iteration).
"""

from __future__ import annotations

from datetime import datetime
from itertools import count

import pytest
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    NetworkWarehouse,
    UnknownNetworkError,
    UnknownVersionError,
    VersionId,
    VersionInfo,
)
from tz_ps_models import NetworkKey, NetworkModel


class FakeNetworkWarehouse(NetworkWarehouse):
    def __init__(self) -> None:
        self._records: dict[NetworkKey, list[tuple[VersionInfo, NetworkModel]]] = {}
        self._ids = count(1)

    def create(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        if not network.project:
            raise ValueError("network.project must not be empty")
        key = network.network_key
        if key in self._records:
            raise NetworkAlreadyExistsError(key)
        info = self._version_info(1, title, description)
        self._records[key] = [(info, network)]
        return info

    def update(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        key = network.network_key
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        info = self._version_info(len(versions) + 1, title, description)
        versions.append((info, network))
        return info

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        if version_id is None:
            return versions[-1][1]
        for info, network in versions:
            if info.version_id == version_id:
                return network
        raise UnknownVersionError(key, version_id)

    def delete(self, key: NetworkKey) -> None:
        if key not in self._records:
            raise UnknownNetworkError(key)
        del self._records[key]

    def exists(self, key: NetworkKey) -> bool:
        return key in self._records

    def list_projects(self) -> list[str]:
        return sorted({key.project for key in self._records})

    def list_networks(self, project: str) -> list[NetworkKey]:
        return [key for key in self._records if key.project == project]

    def list_versions(self, key: NetworkKey) -> list[VersionInfo]:
        versions = self._records.get(key)
        if versions is None:
            raise UnknownNetworkError(key)
        return [info for info, _ in versions]

    def _version_info(self, version_number: int, title: str, description: str) -> VersionInfo:
        return VersionInfo(
            version_id=VersionId(str(next(self._ids))),
            version_number=version_number,
            title=title,
            description=description,
            created_at=datetime(2026, 1, version_number),
        )


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project=project, name=name, framework_name="pypsa")


@pytest.fixture()
def warehouse() -> FakeNetworkWarehouse:
    return FakeNetworkWarehouse()


class TestCreate:
    def test_create_returns_first_version(self, warehouse: FakeNetworkWarehouse) -> None:
        info = warehouse.create(_network(), title="Initial version")
        assert info.version_number == 1
        assert info.title == "Initial version"

    def test_create_rejects_empty_project(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(ValueError, match="project"):
            warehouse.create(_network(project=""), title="Initial version")

    def test_create_twice_raises_already_exists(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="Initial version")
        with pytest.raises(NetworkAlreadyExistsError):
            warehouse.create(_network(), title="Second attempt")


class TestUpdate:
    def test_update_appends_a_version(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="Initial version")
        info = warehouse.update(_network(), title="Adds a solar plant")
        assert info.version_number == 2
        assert info.title == "Adds a solar plant"

    def test_update_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.update(_network(), title="No such record")


class TestGet:
    def test_get_returns_latest_by_default(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="v1")
        updated = _network()
        updated.set_components([])
        warehouse.update(updated, title="v2")
        result = warehouse.get(_network().network_key)
        assert result == updated

    def test_get_specific_version(self, warehouse: FakeNetworkWarehouse) -> None:
        first = warehouse.create(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        result = warehouse.get(_network().network_key, version_id=first.version_id)
        assert result == _network()

    def test_get_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get(NetworkKey(project="acme", name="missing"))

    def test_get_unknown_version_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.get(_network().network_key, version_id=VersionId("nope"))


class TestDelete:
    def test_delete_removes_the_record(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="v1")
        warehouse.delete(_network().network_key)
        assert not warehouse.exists(_network().network_key)

    def test_delete_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.delete(_network().network_key)


class TestExists:
    def test_false_when_absent(self, warehouse: FakeNetworkWarehouse) -> None:
        assert not warehouse.exists(_network().network_key)

    def test_true_when_present(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="v1")
        assert warehouse.exists(_network().network_key)


class TestListing:
    def test_list_projects(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(project="acme", name="a"), title="v1")
        warehouse.create(_network(project="beta", name="b"), title="v1")
        assert warehouse.list_projects() == ["acme", "beta"]

    def test_list_networks_scoped_to_project(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(project="acme", name="a"), title="v1")
        warehouse.create(_network(project="acme", name="b"), title="v1")
        warehouse.create(_network(project="beta", name="c"), title="v1")
        assert set(warehouse.list_networks("acme")) == {
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="acme", name="b"),
        }

    def test_list_versions_oldest_first(self, warehouse: FakeNetworkWarehouse) -> None:
        warehouse.create(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        warehouse.update(_network(), title="v3")
        versions = warehouse.list_versions(_network().network_key)
        assert [v.title for v in versions] == ["v1", "v2", "v3"]
        assert [v.version_number for v in versions] == [1, 2, 3]

    def test_list_versions_unknown_network_raises(self, warehouse: FakeNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.list_versions(_network().network_key)
