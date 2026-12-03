from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import json_network_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    NETWORK_FILE,
    build_dashboards_path,
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_dashboard_warehouse import (
    JsonDashboardWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_models import Dashboard, NetworkKey, NetworkModel, ProjectModel

_KEY = NetworkKey(project="acme", name="baseline")
_SEED = (
    Dashboard(
        id="default",
        name="Overview",
        is_default=True,
        needs_results=False,
        revision="first",
        cards=(),
    ),
)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def networks(tmp_path: Path) -> JsonNetworkWarehouse:
    networks = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    return networks


def _build_network() -> NetworkModel:
    return NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa")


def _stop(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


def test_a_delete_whose_record_cannot_be_removed_keeps_the_dashboards(
    tmp_path: Path, networks: JsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    unlink = Path.unlink

    def refuse_the_record(path: Path, missing_ok: bool = False) -> None:
        if path.name == NETWORK_FILE:
            raise PermissionError(path)
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", refuse_the_record)

    # Act
    with pytest.raises(PermissionError):
        networks.delete(_KEY)

    # Assert
    assert networks.exists(_KEY)
    assert dashboards.find(_KEY) == _SEED


def test_a_delete_stopped_before_the_dashboards_went_leaves_none_to_read(
    tmp_path: Path, networks: JsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    monkeypatch.setattr(json_network_warehouse, "discard_dashboards", _stop)

    # Act
    with pytest.raises(OSError):
        networks.delete(_KEY)

    # Assert
    assert build_dashboards_path(record).exists()
    assert dashboards.find(_KEY) is None
    with pytest.raises(NetworkNotFoundError):
        dashboards.save(_KEY, lambda held: held, seed=_SEED)


def _leave_dashboards_with_no_network(root: Path, key: NetworkKey) -> None:
    """What a delete stopped after its network went leaves under the name."""
    record = build_network_record_path(root, key.project, key.name)
    record.parent.mkdir(parents=True)
    build_dashboards_path(record).write_text('{"dashboards": []}', encoding="utf-8")


def test_a_network_rename_never_takes_the_dashboards_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    renamed = NetworkKey(project=_KEY.project, name="scenario")
    _leave_dashboards_with_no_network(tmp_path, renamed)

    # Act
    networks.rename(_KEY, renamed.name)

    # Assert
    assert dashboards.find(renamed) == _SEED


def test_a_project_rename_never_takes_the_dashboards_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    moved = NetworkKey(project="apex", name=_KEY.name)
    _leave_dashboards_with_no_network(tmp_path, moved)

    # Act
    JsonProjectWarehouse(tmp_path, networks).rename(_KEY.project, moved.project)

    # Assert
    assert dashboards.find(moved) == _SEED


def test_a_new_network_never_reads_dashboards_left_under_its_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    record.parent.mkdir(parents=True)
    build_dashboards_path(record).write_text('{"dashboards": []}', encoding="utf-8")

    # Act
    networks.add(_build_network(), "create")

    # Assert
    assert JsonDashboardWarehouse(tmp_path, networks).find(_KEY) is None
