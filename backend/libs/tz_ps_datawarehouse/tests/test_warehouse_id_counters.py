from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    ComponentsChange,
    ConstraintsChange,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId

KEY = NetworkKey(project="acme", name="baseline")


def _build(root: Path, kind: WarehouseKind) -> Warehouse:
    return build_warehouse(StorageConfig(root_path=str(root), warehouse_kind=kind))


@pytest.fixture(params=[WarehouseKind.NON_VERSIONED, WarehouseKind.GIT], ids=["json", "git"])
def kind(request: pytest.FixtureRequest) -> WarehouseKind:
    held: WarehouseKind = request.param
    return held


def _network(**counters: int) -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="stub")
    network.id_counters = dict(counters)
    return network


def test_a_save_never_lowers_an_id_counter(tmp_path: Path, kind: WarehouseKind) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    warehouse.projects.create(ProjectModel(name=KEY.project))
    warehouse.networks.add(_network(sienna=41, other=2), "first")

    # Act
    warehouse.networks.update(KEY, _network(sienna=40, extra=7), "an older model")

    # Assert
    stored = warehouse.networks.get_version(KEY).network
    assert stored.id_counters == {"extra": 7, "other": 2, "sienna": 41}


def test_a_network_with_no_counter_stores_none(tmp_path: Path, kind: WarehouseKind) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    warehouse.projects.create(ProjectModel(name=KEY.project))

    # Act
    warehouse.networks.add(_network(), "first")

    # Assert
    stored = warehouse.networks.get_version(KEY).network
    assert stored.id_counters == {}
    assert "id_counters" not in stored.model_dump(mode="json")


def test_a_git_save_onto_an_older_parent_keeps_the_current_counter(tmp_path: Path) -> None:
    # Arrange
    warehouse = _build(tmp_path, WarehouseKind.GIT)
    warehouse.projects.create(ProjectModel(name=KEY.project))
    first = warehouse.networks.add(_network(sienna=40), "first")
    warehouse.networks.update(KEY, _network(sienna=41), "second")

    # Act
    warehouse.networks.update(
        KEY, _network(sienna=40), "onto the first", parent_version_id=VersionId(first.version_id)
    )

    # Assert
    assert warehouse.networks.get_version(KEY).network.id_counters == {"sienna": 41}


@pytest.mark.parametrize(
    "content",
    [ConstraintsChange(()), None],
    ids=["constraints", "status-only"],
)
def test_a_git_edit_onto_an_older_parent_keeps_the_current_counter(
    tmp_path: Path, content: ConstraintsChange | None
) -> None:
    # Arrange
    warehouse = _build(tmp_path, WarehouseKind.GIT)
    warehouse.projects.create(ProjectModel(name=KEY.project))
    first = warehouse.networks.add(_network(sienna=40), "first")
    warehouse.networks.update(KEY, _network(sienna=41), "second")

    # Act
    warehouse.networks.update(
        KEY,
        content,
        "onto the first",
        status=NetworkStatus.NOT_RUN,
        parent_version_id=VersionId(first.version_id),
    )

    # Assert
    assert warehouse.networks.get_version(KEY).network.id_counters == {"sienna": 41}


def test_a_components_change_raises_the_id_counters_it_carries(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    warehouse.projects.create(ProjectModel(name=KEY.project))
    warehouse.networks.add(_network(sienna=41, other=2), "first")
    change = ComponentsChange(id_counters={"sienna": 42, "other": 1})

    # Act
    warehouse.networks.update(KEY, change, "a change of components")

    # Assert
    assert warehouse.networks.get_version(KEY).network.id_counters == {"other": 2, "sienna": 42}
