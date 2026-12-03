from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import json_network_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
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
_SEED = (Dashboard(id="default", name="Overview", is_default=True, revision="first", cards=()),)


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


def test_a_delete_stopped_after_its_record_went_leaves_no_dashboards_behind(
    tmp_path: Path, networks: JsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    JsonDashboardWarehouse(tmp_path, networks).save(_KEY, lambda held: held, seed=_SEED)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    monkeypatch.setattr(json_network_warehouse, "discard_series_except", _stop)

    # Act
    with pytest.raises(OSError):
        networks.delete(_KEY)

    # Assert
    assert not record.exists()
    assert not build_dashboards_path(record).exists()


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
