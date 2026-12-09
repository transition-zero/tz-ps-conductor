from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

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
from tz_ps_datawarehouse.errors import CorruptRecordError
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId
from tz_ps_ports import StoredObject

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


def _build_run_values(build_solved_handover: Callable[..., Any]) -> StoredObject:
    rows = [("measure", "supply", "Generator", "gas", None, None, 900.0)]
    held: StoredObject | None = build_solved_handover(
        run_values=rows, computed_measures=("supply",), prefix="measures/run-1"
    ).handover.run_values
    assert held is not None
    return held


def _give_the_record_a_new_version_id(tmp_path: Path) -> None:
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["version_id"] = "moved-on"
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_an_answer_is_not_in_the_document_of_the_version(
    tmp_path: Path, warehouse: JsonNetworkWarehouse
) -> None:
    # Arrange
    version = _current(warehouse)

    # Act
    warehouse.write_query_answers(KEY, {"digest-zz": "text-zz"}, version_id=version)

    # Assert
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    stored = json.dumps(json.loads(path.read_text(encoding="utf-8"))["network"])
    read = json.dumps(
        warehouse.get_document(KEY, version_id=version).record.model_dump(mode="json"), default=str
    )
    for held in (stored, read):
        assert "digest-zz" not in held
        assert "text-zz" not in held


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


@pytest.mark.parametrize(
    "entry",
    [
        "not a mapping",
        {"version_id": "VERSION", "answers": ["not", "a", "mapping"]},
        {"version_id": "VERSION", "answers": {"d1": 900}},
    ],
    ids=["entry-not-a-mapping", "answers-not-a-mapping", "answer-not-text"],
)
def test_a_corrupt_answers_entry_raises_a_corrupt_record_error(
    tmp_path: Path, warehouse: JsonNetworkWarehouse, entry: object
) -> None:
    # Arrange
    path = build_network_record_path(tmp_path, KEY.project, KEY.name)
    payload = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(entry, dict):
        entry = {**entry, "version_id": str(_current(warehouse))}
    payload["query_answers"] = entry
    path.write_text(json.dumps(payload), encoding="utf-8")

    # Act and assert
    with pytest.raises(CorruptRecordError):
        warehouse.find_query_answer(KEY, "d1", version_id=_current(warehouse))


def test_the_run_values_move_before_the_answers_of_the_version_are_dropped(
    warehouse: JsonNetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An answer write is guarded on the revision the read's values had, so the revision
    must move no later than the drop. In the gap between the two the lock is free, so an
    answer stored there would read as current and no drop would follow it."""
    # Arrange
    version = _current(warehouse)
    before = warehouse.read_run_values_revision(KEY, version_id=version)
    seen: list[str] = []
    drop = warehouse._discard_the_query_answers_of

    def _read_the_revision_then_drop(key: NetworkKey, version_id: VersionId) -> None:
        seen.append(warehouse.read_run_values_revision(key, version_id=version_id))
        drop(key, version_id)

    monkeypatch.setattr(warehouse, "_discard_the_query_answers_of", _read_the_revision_then_drop)

    # Act
    warehouse.update_run_values(KEY, _build_run_values(build_solved_handover), version_id=version)

    # Assert
    assert seen == [warehouse.read_run_values_revision(KEY, version_id=version)]
    assert before not in seen
