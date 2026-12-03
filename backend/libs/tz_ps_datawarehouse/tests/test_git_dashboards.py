from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_dashboards_path,
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_dashboard_warehouse import (
    JsonDashboardWarehouse,
)
from tz_ps_models import Dashboard, NetworkKey, NetworkModel, ProjectModel, TextCard

_KEY = NetworkKey(project="acme", name="baseline")
_SEED = (
    Dashboard(
        id="default",
        name="Overview",
        is_default=True,
        revision="first",
        cards=(TextCard(id="note", kind="text", cols=6, rows=2, heading="Heading", note=""),),
    ),
)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def test_a_save_moves_no_ref_and_writes_no_object(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    before = (_git.list_refs(tmp_path, "refs/"), _count_git_objects(tmp_path))

    # Act
    dashboards.save(_KEY, lambda held: held, seed=_SEED)

    # Assert
    assert dashboards.find(_KEY) == _SEED
    assert (_git.list_refs(tmp_path, "refs/"), _count_git_objects(tmp_path)) == before


def test_a_delete_removes_the_dashboards_of_a_network_whose_mirror_record_is_gone(
    tmp_path: Path,
) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    network = NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa")
    networks.add(network, "create")
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    build_network_record_path(tmp_path, _KEY.project, _KEY.name).unlink()

    # Act
    networks.delete(_KEY)

    # Assert
    networks.add(network, "create again")
    assert dashboards.find(_KEY) is None


@pytest.mark.parametrize(
    "stored",
    ["{", "[]", '{"dashboards": [{"id": "default"}]}'],
    ids=["cut-short", "a-list", "half"],
)
def test_dashboards_that_cannot_be_read_are_a_corrupt_record(tmp_path: Path, stored: str) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    build_dashboards_path(record).write_text(stored, encoding="utf-8")

    # Act / Assert
    with pytest.raises(CorruptRecordError):
        dashboards.find(_KEY)
    with pytest.raises(CorruptRecordError):
        dashboards.save(_KEY, lambda held: held, seed=_SEED)
    assert build_dashboards_path(record).read_text(encoding="utf-8") == stored


def test_a_project_rename_carries_the_dashboards_of_a_network_whose_mirror_record_is_gone(
    tmp_path: Path,
) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    projects = GitJsonProjectWarehouse(tmp_path, networks)
    projects.create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(_KEY, lambda held: held, seed=_SEED)
    old_record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    old_record.unlink()
    moved = NetworkKey(project="apex", name=_KEY.name)

    # Act
    projects.rename(_KEY.project, moved.project)

    # Assert
    assert (dashboards.find(moved), dashboards.find(_KEY)) == (_SEED, None)
    assert not build_dashboards_path(old_record).exists()


def test_a_new_network_never_reads_dashboards_left_under_its_name(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    record.parent.mkdir(parents=True)
    build_dashboards_path(record).write_text('{"dashboards": []}', encoding="utf-8")

    # Act
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )

    # Assert
    assert JsonDashboardWarehouse(tmp_path, networks).find(_KEY) is None


def _count_git_objects(root: Path) -> bytes:
    return _git._run_git(["count-objects", "-v"], cwd=root)
