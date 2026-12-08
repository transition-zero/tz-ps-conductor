from __future__ import annotations

import contextlib
import threading
from pathlib import Path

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
