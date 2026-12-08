from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(tmp_path: Path) -> JsonNetworkWarehouse:
    networks = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _current(warehouse: JsonNetworkWarehouse) -> VersionId:
    return warehouse.get_record(KEY).version.version_id


def _give_the_record_a_new_version_id(tmp_path: Path) -> None:
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["version_id"] = "moved-on"
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_an_answer_is_not_part_of_the_version_the_reader_answers(
    warehouse: JsonNetworkWarehouse,
) -> None:
    version = _current(warehouse)

    warehouse.write_query_answers(KEY, {"abc": "1"}, version_id=version)

    document = warehouse.get_document(KEY, version_id=version)
    assert "abc" not in document.record.metadata


def test_an_edit_leaves_the_new_version_no_answer_of_the_old_one(
    warehouse: JsonNetworkWarehouse,
) -> None:
    # Arrange
    before = _current(warehouse)
    warehouse.write_query_answers(KEY, {"d1": "900 MW"}, version_id=before)

    # Act
    warehouse.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)

    # Assert
    after = _current(warehouse)
    assert after != before
    assert warehouse.find_query_answer(KEY, "d1", version_id=after) is None


def test_an_answer_held_across_a_change_of_version_id_reads_as_nothing(
    tmp_path: Path, warehouse: JsonNetworkWarehouse
) -> None:
    # Arrange
    warehouse.write_query_answers(KEY, {"d1": "900 MW"}, version_id=_current(warehouse))

    # Act
    _give_the_record_a_new_version_id(tmp_path)

    # Assert
    found = warehouse.find_query_answer(KEY, "d1", version_id=_current(warehouse))
    assert found is None


def test_a_write_drops_the_answers_of_an_earlier_version_id(
    tmp_path: Path, warehouse: JsonNetworkWarehouse
) -> None:
    # Arrange
    warehouse.write_query_answers(KEY, {"d1": "900 MW"}, version_id=_current(warehouse))
    _give_the_record_a_new_version_id(tmp_path)

    # Act
    warehouse.write_query_answers(KEY, {"d2": "1200 MW"}, version_id=_current(warehouse))

    # Assert
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    held = json.loads(path.read_text(encoding="utf-8"))["query_answers"]["answers"]
    assert held == {"d2": "1200 MW"}


def test_a_write_keeps_the_id_a_record_from_before_version_tokens_reads_off_its_mtime(
    tmp_path: Path, warehouse: JsonNetworkWarehouse
) -> None:
    # Arrange
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    payload = json.loads(path.read_text(encoding="utf-8"))
    del payload["version_id"]
    path.write_text(json.dumps(payload), encoding="utf-8")
    before = _current(warehouse)

    # Act
    warehouse.write_query_answers(KEY, {"d1": "900 MW"}, version_id=before)

    # Assert
    assert _current(warehouse) == before
    assert warehouse.find_query_answer(KEY, "d1", version_id=before) == "900 MW"
