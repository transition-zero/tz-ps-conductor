from __future__ import annotations

import json
import logging
import sqlite3
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple, NoReturn

import pytest
from tz_ps_datawarehouse.adapters.outbound._summaries import build_network_summary
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_network_rename,
    _git_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    INDEX_FILE_NAME,
    NetworkIndex,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index_sync import (
    NetworkSegments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    PROJECTS_DIRECTORY,
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._record_cache import RecordCache
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    StoredNetwork,
)
from tz_ps_datawarehouse.config import STATE_DIRECTORY
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import (
    ComponentModel,
    CopiedFrom,
    NetworkKey,
    NetworkModel,
    NetworkOrder,
    NetworkStatus,
    NetworkSummary,
    ProjectModel,
    VersionId,
)

BASELINE = NetworkKey("acme", "baseline")
FEW_NETWORKS = 10
MANY_NETWORKS = 60


class _Warehouses(NamedTuple):
    networks: GitJsonNetworkWarehouse
    projects: GitJsonProjectWarehouse


def _build_warehouses(root: Path) -> _Warehouses:
    networks = GitJsonNetworkWarehouse(root)
    return _Warehouses(networks, GitJsonProjectWarehouse(root, networks))


def _add_network(warehouses: _Warehouses, key: NetworkKey) -> None:
    if not warehouses.projects.exists(key.project):
        warehouses.projects.create(ProjectModel(name=key.project))
    network = NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="bus0", component_type="Bus"))
    warehouses.networks.add(network, "create network")


def _add_networks(warehouses: _Warehouses, count: int) -> None:
    for number in range(count):
        _add_network(warehouses, NetworkKey(("acme", "zeta")[number % 2], f"network-{number}"))


def _build_index_path(root: Path) -> Path:
    return root / STATE_DIRECTORY / INDEX_FILE_NAME


def _build_segments(key: NetworkKey) -> tuple[str, str]:
    return encode_project_segment(key.project), encode_segment(key.name)


def _move_current_with_plumbing(root: Path, key: NetworkKey) -> str:
    """A new version with one more component, which no warehouse call wrote."""
    project, name = _build_segments(key)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(project, name)
    parent = _git.find_ref_sha(root, ref)
    assert parent is not None
    document = json.loads(_git.read_blob_at_path(root, parent, f"{name}.json"))
    document["components"].append({"name": "gas", "component_type": "Generator"})
    blob = _git.write_object(root, json.dumps(document).encode("utf-8"))
    commit = _git.commit_tree(
        root, _git.write_tree(root, {f"{name}.json": blob}), parent, "x", "", 2
    )
    _git.update_refs(root, [_git.RefUpdate(ref, commit, parent)])
    return commit


def _count_git_calls(monkeypatch: pytest.MonkeyPatch, action: Callable[[], object]) -> int:
    calls: list[list[str]] = []
    run_git = _git._run_git

    def counting(args: list[str], **kwargs: Any) -> bytes:
        calls.append(args)
        return run_git(args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(_git, "_run_git", counting)
        action()
    return len(calls)


def _count_listing_calls(
    root: Path, monkeypatch: pytest.MonkeyPatch, count: int
) -> tuple[int, int]:
    warehouses = _build_warehouses(root)
    _add_networks(warehouses, count)
    summaries = _count_git_calls(
        monkeypatch,
        lambda: warehouses.networks.list_summaries(NetworkOrder.LAST_UPDATED_FIRST, limit=6),
    )
    projects = _count_git_calls(monkeypatch, warehouses.projects.list)
    return summaries, projects


def _read_answers(warehouses: _Warehouses) -> tuple[object, ...]:
    return (
        warehouses.networks.list_summaries(NetworkOrder.NAME, limit=100),
        warehouses.networks.list_summaries(NetworkOrder.LAST_UPDATED_FIRST, limit=100),
        warehouses.projects.list(),
    )


def _list_indexed_summaries(root: Path) -> list[NetworkSummary]:
    index = NetworkIndex(_build_index_path(root))
    rows = index.read_summary_page(NetworkOrder.PROJECT, limit=1000, offset=0)[0]
    return [row.summary for row in rows]


def _build_expected_summaries(networks: GitJsonNetworkWarehouse) -> list[NetworkSummary]:
    keys = sorted(networks.list(), key=lambda key: (key.project or "_unassigned", key.name))
    return [build_network_summary(networks.get_record(key)) for key in keys]


def test_a_listing_makes_the_same_git_calls_for_few_and_many_networks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Act
    few = _count_listing_calls(tmp_path / "few", monkeypatch, FEW_NETWORKS)
    many = _count_listing_calls(tmp_path / "many", monkeypatch, MANY_NETWORKS)

    # Assert
    assert few == many


def test_a_listing_does_not_touch_the_record_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_networks(warehouses, 3)
    _add_network(warehouses, BASELINE)
    _move_current_with_plumbing(tmp_path, BASELINE)

    def refuse(*args: object) -> NoReturn:
        raise AssertionError("the listing touched the record cache")

    monkeypatch.setattr(RecordCache, "find_record", refuse)
    monkeypatch.setattr(RecordCache, "set_record", refuse)

    # Act
    page = warehouses.networks.list_summaries(limit=6)

    # Assert
    assert page.total == 4


def test_construction_packs_the_refs(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)

    # Act
    GitJsonNetworkWarehouse(tmp_path)

    # Assert
    loose = tmp_path / ".git" / "refs" / "tz-ps-warehouse"
    assert [path for path in loose.rglob("*") if path.is_file()] == []


def _remove_the_mirror(root: Path) -> None:
    for path in sorted((root / PROJECTS_DIRECTORY).rglob("*"), reverse=True):
        path.rmdir() if path.is_dir() else path.unlink()


@pytest.mark.parametrize(
    "lose_more",
    [
        pytest.param(lambda root: None, id="read-from-the-mirror"),
        pytest.param(_remove_the_mirror, id="read-from-git"),
    ],
)
def test_a_lost_index_is_built_again_with_the_same_answers(
    tmp_path: Path, lose_more: Callable[[Path], None]
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_networks(warehouses, 4)
    time.sleep(1.1)  # git dates a commit to the whole second
    _add_network(warehouses, BASELINE)
    before = _read_answers(warehouses)
    index_path = _build_index_path(tmp_path)
    for path in index_path.parent.glob(f"{INDEX_FILE_NAME}*"):
        path.unlink()
    lose_more(tmp_path)

    # Act
    after = _read_answers(_build_warehouses(tmp_path))

    # Assert
    assert after == before
    assert len(NetworkIndex(index_path).read_version_shas()) == 5


def test_a_damaged_index_is_built_again_with_the_same_answers(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_networks(warehouses, 4)
    before = _read_answers(warehouses)
    index_path = _build_index_path(tmp_path)
    for path in index_path.parent.glob(f"{INDEX_FILE_NAME}*"):
        path.unlink()
    index_path.write_bytes(b"not a database " * 100)

    # Act
    after = _read_answers(_build_warehouses(tmp_path))

    # Assert
    assert after == before


def test_a_first_build_reads_an_in_step_mirror_and_not_each_commit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _add_networks(_build_warehouses(tmp_path), 3)
    for path in _build_index_path(tmp_path).parent.glob(f"{INDEX_FILE_NAME}*"):
        path.unlink()
    calls: list[tuple[list[str], bytes]] = []
    run_git = _git._run_git

    def recording(args: list[str], **kwargs: Any) -> bytes:
        calls.append((args, kwargs.get("input_bytes") or b""))
        return run_git(args, **kwargs)

    monkeypatch.setattr(_git, "_run_git", recording)

    # Act
    GitJsonNetworkWarehouse(tmp_path)

    # Assert
    assert len(NetworkIndex(_build_index_path(tmp_path)).read_version_shas()) == 3
    assert [args for args, stdin in calls if args[0] == "rev-list" or b".json" in stdin] == []


def test_a_network_made_without_git_is_indexed_to_the_whole_second(tmp_path: Path) -> None:
    # Arrange
    json_networks = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, json_networks).create(ProjectModel(name=BASELINE.project))
    network = NetworkModel(
        project_name=BASELINE.project, name=BASELINE.name, framework_name="pypsa"
    )
    json_networks.add(network, "create network")

    # Act
    networks = GitJsonNetworkWarehouse(tmp_path)

    # Assert
    assert _list_indexed_summaries(tmp_path) == _build_expected_summaries(networks)


def test_a_network_made_without_git_is_listed_with_its_status(tmp_path: Path) -> None:
    # Arrange
    json_networks = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, json_networks).create(ProjectModel(name=BASELINE.project))
    network = NetworkModel(
        project_name=BASELINE.project,
        name=BASELINE.name,
        framework_name="pypsa",
        status=NetworkStatus.SUCCEEDED,
    )
    json_networks.add(network, "create network")

    # Act
    page = GitJsonNetworkWarehouse(tmp_path).list_summaries(NetworkOrder.NAME, limit=10)

    # Assert
    assert [summary.status for summary in page.items] == [NetworkStatus.SUCCEEDED]


def _count_file_reads(monkeypatch: pytest.MonkeyPatch) -> list[Path]:
    reads: list[Path] = []
    read_payload = StoredNetwork.payload_in

    def count_then_read(path: Path) -> dict[str, Any]:
        reads.append(path)
        return read_payload(path)

    monkeypatch.setattr(StoredNetwork, "payload_in", staticmethod(count_then_read))
    return reads


def test_a_non_versioned_project_read_parses_each_network_file_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks = JsonNetworkWarehouse(tmp_path)
    projects = JsonProjectWarehouse(tmp_path, networks)
    projects.create(ProjectModel(name="acme"))
    for name in ("a", "b", "c"):
        networks.add(NetworkModel(project_name="acme", name=name, framework_name="pypsa"), "x")
    reads = _count_file_reads(monkeypatch)

    # Act
    record = projects.get("acme")

    # Assert
    assert record.network_count == 3
    assert len(reads) == 3


def test_a_ref_moved_without_its_row_answers_the_new_version(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    moved = _move_current_with_plumbing(tmp_path, BASELINE)

    # Act
    page = warehouses.networks.list_summaries(limit=6)

    # Assert
    assert [summary.version_id for summary in page.items] == [VersionId(moved)]
    assert page.items[0].component_counts == {"Bus": 1, "Generator": 1}


def test_the_repair_puts_a_stale_row_in_its_place(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    moved = _move_current_with_plumbing(tmp_path, BASELINE)

    # Act
    warehouses.networks.update_index()

    # Assert
    index = NetworkIndex(_build_index_path(tmp_path))
    assert index.read_version_shas() == {_build_segments(BASELINE): moved}
    assert _list_indexed_summaries(tmp_path) == _build_expected_summaries(warehouses.networks)


def test_the_repair_deletes_the_row_of_a_ref_git_no_longer_holds(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(BASELINE))
    _git.delete_refs(tmp_path, [ref])

    # Act
    warehouses.networks.update_index()

    # Assert
    assert len(NetworkIndex(_build_index_path(tmp_path)).read_version_shas()) == 0


def _write_after_the_repair_reads_the_refs(
    monkeypatch: pytest.MonkeyPatch, write: Callable[[], object]
) -> None:
    read_refs = _git.read_current_refs
    pending = [write]

    def read_then_write(*args: Any, **kwargs: Any) -> object:
        refs = read_refs(*args, **kwargs)
        while pending:
            pending.pop()()
        return refs

    monkeypatch.setattr(_git, "read_current_refs", read_then_write)


def _add_a_bus(warehouses: _Warehouses, name: str) -> None:
    network = warehouses.networks.get_version(BASELINE).network
    network.add_or_replace(ComponentModel(name=name, component_type="Bus"))
    warehouses.networks.update(BASELINE, network, f"add {name}")


def _read_current_sha(root: Path, key: NetworkKey) -> str | None:
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(key))
    return _git.find_ref_sha(root, ref)


def test_the_repair_keeps_a_save_newer_than_the_refs_it_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    with monkeypatch.context() as failing:
        _fail_every_index_write(failing)
        _add_a_bus(warehouses, "bus1")
    _write_after_the_repair_reads_the_refs(monkeypatch, lambda: _add_a_bus(warehouses, "bus2"))

    # Act
    warehouses.networks.update_index()

    # Assert
    index = NetworkIndex(_build_index_path(tmp_path))
    assert index.read_version_shas() == {
        _build_segments(BASELINE): _read_current_sha(tmp_path, BASELINE)
    }


def test_the_repair_keeps_a_network_made_again_after_the_refs_it_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(BASELINE))
    _git.delete_refs(tmp_path, [ref])
    _write_after_the_repair_reads_the_refs(monkeypatch, lambda: _add_network(warehouses, BASELINE))

    # Act
    warehouses.networks.update_index()

    # Assert
    index = NetworkIndex(_build_index_path(tmp_path))
    assert index.read_version_shas() == {
        _build_segments(BASELINE): _read_current_sha(tmp_path, BASELINE)
    }


def test_the_repair_adds_no_row_for_a_network_deleted_after_the_refs_it_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    with monkeypatch.context() as failing:
        _fail_every_index_write(failing)
        _add_network(warehouses, BASELINE)
    _write_after_the_repair_reads_the_refs(
        monkeypatch, lambda: warehouses.networks.delete(BASELINE)
    )

    # Act
    warehouses.networks.update_index()

    # Assert
    assert len(NetworkIndex(_build_index_path(tmp_path)).read_version_shas()) == 0


def _fail_the_root_commit_read_of(monkeypatch: pytest.MonkeyPatch, commit_sha: str) -> None:
    read_root_commit = _git._read_root_commit

    def fail_for_one_commit(root: Path, sha: str) -> str:
        if sha == commit_sha:
            raise GitCommandError(["rev-list"], 128, "fatal: bad object")
        return read_root_commit(root, sha)

    monkeypatch.setattr(_git, "_read_root_commit", fail_for_one_commit)


def test_a_listing_leaves_out_a_network_whose_commit_git_cannot_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    _add_network(warehouses, NetworkKey("acme", "other"))
    _fail_the_root_commit_read_of(monkeypatch, _move_current_with_plumbing(tmp_path, BASELINE))

    # Act
    page = warehouses.networks.list_summaries(NetworkOrder.NAME, limit=10)

    # Assert
    assert [summary.key for summary in page.items] == [NetworkKey("acme", "other")]
    assert page.total == 1


def test_a_project_rename_moves_its_networks_to_the_top(tmp_path: Path) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    time.sleep(1.1)  # git dates a commit to the whole second
    _add_network(warehouses, NetworkKey("zeta", "later"))
    time.sleep(1.1)

    # Act
    warehouses.projects.rename("acme", "renamed")

    # Assert
    page = warehouses.networks.list_summaries(NetworkOrder.LAST_UPDATED_FIRST, limit=6)
    assert [summary.key for summary in page.items] == [
        NetworkKey("renamed", "baseline"),
        NetworkKey("zeta", "later"),
    ]
    assert warehouses.projects.get("renamed").network_count == 1


def _update_a_network(warehouses: _Warehouses) -> None:
    network = warehouses.networks.get_version(BASELINE).network
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    warehouses.networks.update(BASELINE, network, "add gas")


def _rename_a_network(warehouses: _Warehouses) -> None:
    warehouses.networks.rename(BASELINE, "renamed")


def _rename_a_project(warehouses: _Warehouses) -> None:
    warehouses.projects.rename("acme", "renamed")


def _copy_a_network(warehouses: _Warehouses) -> None:
    source = warehouses.networks.get_record(BASELINE).version.version_id
    network = NetworkModel(project_name="zeta", name="copy", framework_name="pypsa")
    copied_from = CopiedFrom(project="acme", network="baseline", version_id=source)
    warehouses.networks.add(network, "copy", copied_from=copied_from)


def _restore_a_version(warehouses: _Warehouses) -> None:
    first = warehouses.networks.get_record(BASELINE).version.version_id
    _update_a_network(warehouses)
    network = warehouses.networks.get_version(BASELINE, version_id=first).network
    warehouses.networks.update(BASELINE, network, "restore", restored_from=first)


def _delete_a_network(warehouses: _Warehouses) -> None:
    warehouses.networks.delete(BASELINE)


def _delete_a_project_with_its_networks(warehouses: _Warehouses) -> None:
    warehouses.projects.delete("acme", cascade=True)


@pytest.mark.parametrize(
    "write",
    [
        pytest.param(lambda warehouses: None, id="add"),
        pytest.param(_update_a_network, id="update"),
        pytest.param(_rename_a_network, id="network-rename"),
        pytest.param(_rename_a_project, id="project-rename"),
        pytest.param(_copy_a_network, id="copy"),
        pytest.param(_restore_a_version, id="restore"),
        pytest.param(_delete_a_network, id="delete"),
        pytest.param(_delete_a_project_with_its_networks, id="project-delete"),
    ],
)
def test_each_write_keeps_its_row_in_step_with_git(
    tmp_path: Path, write: Callable[[_Warehouses], None]
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    _add_network(warehouses, NetworkKey("acme", "other"))
    _add_network(warehouses, NetworkKey("zeta", "later"))

    # Act
    write(warehouses)

    # Assert
    assert _list_indexed_summaries(tmp_path) == _build_expected_summaries(warehouses.networks)


def _fail_every_index_write(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*args: object) -> NoReturn:
        raise sqlite3.OperationalError("database is locked")

    for method in ("save_networks", "delete", "delete_project"):
        monkeypatch.setattr(NetworkIndex, method, refuse)


def _count_calls(monkeypatch: pytest.MonkeyPatch, module: Any, name: str) -> list[object]:
    calls: list[object] = []
    original = getattr(module, name)

    def counting(*args: Any) -> None:
        calls.append(args)
        original(*args)

    monkeypatch.setattr(module, name, counting)
    return calls


def test_a_save_answers_success_when_the_index_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    network = warehouses.networks.get_version(BASELINE).network
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    _fail_every_index_write(monkeypatch)

    # Act
    with caplog.at_level(logging.WARNING):
        warehouses.networks.update(BASELINE, network, "add gas")

    # Assert
    segments = _build_segments(BASELINE)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*segments)
    saved = _git.find_ref_sha(tmp_path, ref)
    assert VersionId(str(saved)) == warehouses.networks.get_record(BASELINE).version.version_id
    marker = _git.read_published_mirror_markers(tmp_path)[NetworkSegments(*segments)]
    assert marker.commit_sha == saved
    assert any(
        "baseline" in record.getMessage() and record.levelno == logging.WARNING
        for record in caplog.records
    )


def test_the_repair_lists_a_version_saved_while_the_index_write_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    network = warehouses.networks.get_version(BASELINE).network
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    with monkeypatch.context() as patch:
        _fail_every_index_write(patch)
        warehouses.networks.update(BASELINE, network, "add gas")

    # Act
    warehouses.networks.update_index()

    # Assert
    assert _list_indexed_summaries(tmp_path) == _build_expected_summaries(warehouses.networks)
    assert _list_indexed_summaries(tmp_path)[0].component_counts == {"Bus": 1, "Generator": 1}


def test_a_network_rename_finishes_its_alias_when_the_index_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    restamps = _count_calls(monkeypatch, _git_network_rename, "_update_the_alias_stamp")
    _fail_every_index_write(monkeypatch)

    # Act
    warehouses.networks.rename(BASELINE, "renamed")

    # Assert
    assert warehouses.networks.get_record(NetworkKey("acme", "renamed")).key.name == "renamed"
    assert [alias.new_name for alias in warehouses.networks.list_aliases()] == ["renamed"]
    assert len(restamps) == 1


def test_a_project_rename_finishes_its_alias_when_the_index_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    restamps = _count_calls(monkeypatch, _git_rename, "_restamp_the_alias")
    _fail_every_index_write(monkeypatch)

    # Act
    warehouses.projects.rename("acme", "renamed")

    # Assert
    assert (
        warehouses.networks.get_record(NetworkKey("renamed", "baseline")).key.project == "renamed"
    )
    assert [alias.new_name for alias in warehouses.projects.list_aliases()] == ["renamed"]
    assert len(restamps) == 1


def test_a_delete_answers_success_when_the_index_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    _fail_every_index_write(monkeypatch)

    # Act
    warehouses.networks.delete(BASELINE)

    # Assert
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(BASELINE))
    assert _git.find_ref_sha(tmp_path, ref) is None


def test_a_project_delete_answers_success_when_the_index_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouses = _build_warehouses(tmp_path)
    _add_network(warehouses, BASELINE)
    _fail_every_index_write(monkeypatch)

    # Act
    warehouses.projects.delete("acme", cascade=True)

    # Assert
    ref = GitJsonNetworkWarehouse.build_network_current_ref(*_build_segments(BASELINE))
    assert _git.find_ref_sha(tmp_path, ref) is None
