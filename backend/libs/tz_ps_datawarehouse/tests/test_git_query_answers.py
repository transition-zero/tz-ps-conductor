from __future__ import annotations

import contextlib
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import GitReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId
from tz_ps_ports import StoredObject

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _current(warehouse: GitJsonNetworkWarehouse) -> VersionId:
    return warehouse.get_record(KEY).version.version_id


def _build_run_values(build_solved_handover: Callable[..., Any]) -> StoredObject:
    rows = [("measure", "supply", "Generator", "gas", None, None, 900.0)]
    held: StoredObject | None = build_solved_handover(
        run_values=rows, computed_measures=("supply",), prefix="measures/run-1"
    ).handover.run_values
    assert held is not None
    return held


def _list_answer_refs(root: Path) -> list[str]:
    return [ref for ref, _ in _git.list_refs(root, _git.QUERY_ANSWERS_REFS_PREFIX)]


def test_the_answers_live_in_a_ref_named_for_the_commit(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    version = _current(warehouse)

    warehouse.write_query_answers(KEY, {"abc123": '{"format": 1}'}, version_id=version)

    assert _list_answer_refs(tmp_path) == [_git.build_query_answers_ref(str(version))]


def test_an_answer_is_not_merged_into_the_version_s_document(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    """The figures ref beside this one IS merged into every read, so this is the line a
    reader would break."""
    version = _current(warehouse)

    warehouse.write_query_answers(KEY, {"abc123": '{"format": 1}'}, version_id=version)

    # A second warehouse, because the first one's record cache answers from before the write.
    unread = GitJsonNetworkWarehouse(tmp_path)
    document = unread.get_document(KEY, version_id=version)
    assert "abc123" not in document.record.metadata


def test_a_deleted_version_leaves_no_answer_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    root = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
    branch = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
    warehouse.write_query_answers(KEY, {"abc": "1"}, version_id=branch)

    warehouse.delete_version(KEY, branch)

    assert _list_answer_refs(tmp_path) == []


def test_a_deleted_network_leaves_no_answer_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    warehouse.write_query_answers(KEY, {"abc": "1"}, version_id=_current(warehouse))

    warehouse.delete(KEY)

    assert _list_answer_refs(tmp_path) == []


def test_a_deleted_project_leaves_no_answer_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    warehouse.write_query_answers(KEY, {"abc": "1"}, version_id=_current(warehouse))

    GitJsonProjectWarehouse(tmp_path, warehouse).delete(KEY.project, cascade=True)

    assert _list_answer_refs(tmp_path) == []


def test_two_writers_to_one_version_keep_both_answers(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    version = _current(warehouse)
    barrier = threading.Barrier(2)
    find_sha = _git.find_query_answers_ref_sha

    def meet_after_reading(root: Path, commit_sha: str, *, reader: GitReader | None = None) -> str:
        sha = find_sha(root, commit_sha, reader=reader)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=1)
        return sha

    monkeypatch.setattr(_git, "find_query_answers_ref_sha", meet_after_reading)
    errors: list[BaseException] = []

    def write(digest: str) -> None:
        try:
            warehouse.write_query_answers(KEY, {digest: digest}, version_id=version)
        except BaseException as failure:
            errors.append(failure)

    threads = [threading.Thread(target=write, args=(digest,)) for digest in ("one", "two")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    held = [
        warehouse.find_query_answer(KEY, digest, version_id=version) for digest in ("one", "two")
    ]
    assert held == ["one", "two"]


def test_the_run_values_move_before_the_answers_of_the_version_are_dropped(
    warehouse: GitJsonNetworkWarehouse,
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
