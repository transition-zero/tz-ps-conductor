from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import json_network_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    NETWORK_FILE,
    build_network_record_path,
    build_views_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_view_warehouse import (
    JsonViewWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, View

_KEY = NetworkKey(project="acme", name="baseline")
_SEED = (
    View(
        id="default",
        name="Overview",
        is_default=True,
        needs_results=False,
        revision="first",
        panels=(),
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


def test_a_delete_whose_record_cannot_be_removed_keeps_the_views(
    tmp_path: Path, networks: JsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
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
    assert views.find(_KEY) == _SEED


def test_a_delete_stopped_before_the_views_went_leaves_none_to_read(
    tmp_path: Path, networks: JsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    monkeypatch.setattr(json_network_warehouse, "discard_views", _stop)

    # Act
    with pytest.raises(OSError):
        networks.delete(_KEY)

    # Assert
    assert build_views_path(record).exists()
    assert views.find(_KEY) is None
    with pytest.raises(NetworkNotFoundError):
        views.save(_KEY, lambda held: held, seed=_SEED)


def _leave_views_with_no_network(root: Path, key: NetworkKey) -> None:
    """What a delete stopped after its network went leaves under the name."""
    record = build_network_record_path(root, key.project, key.name)
    record.parent.mkdir(parents=True)
    build_views_path(record).write_text('{"views": []}', encoding="utf-8")


def test_a_network_rename_never_takes_the_views_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    renamed = NetworkKey(project=_KEY.project, name="scenario")
    _leave_views_with_no_network(tmp_path, renamed)

    # Act
    networks.rename(_KEY, renamed.name)

    # Assert
    assert views.find(renamed) == _SEED


def test_a_project_rename_never_takes_the_views_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    networks.add(_build_network(), "create")
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    moved = NetworkKey(project="apex", name=_KEY.name)
    _leave_views_with_no_network(tmp_path, moved)

    # Act
    JsonProjectWarehouse(tmp_path, networks).rename(_KEY.project, moved.project)

    # Assert
    assert views.find(moved) == _SEED


def test_a_new_network_never_reads_views_left_under_its_name(
    tmp_path: Path, networks: JsonNetworkWarehouse
) -> None:
    # Arrange
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    record.parent.mkdir(parents=True)
    build_views_path(record).write_text('{"views": []}', encoding="utf-8")

    # Act
    networks.add(_build_network(), "create")

    # Assert
    assert JsonViewWarehouse(tmp_path, networks).find(_KEY) is None
