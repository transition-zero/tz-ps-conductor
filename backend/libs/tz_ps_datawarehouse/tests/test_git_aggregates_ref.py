from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import (
    AGGREGATES_FILE,
    AGGREGATES_REFS_PREFIX,
    UNBORN,
    build_aggregates_ref,
    commit_tree,
    find_aggregates_sha,
    list_refs,
    write_aggregates_ref,
    write_object,
    write_tree,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel, VersionId

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture()
def root(tmp_path: Path) -> Path:
    GitJsonNetworkWarehouse(tmp_path)
    return tmp_path


def _a_small_parquet() -> bytes:
    return b"PAR1" + b"a row for one series" + b"PAR1"


def _commit_a_version(root: Path, entries: dict[str, str]) -> str:
    return commit_tree(root, write_tree(root, entries), None, "a version", "", 1)


def _commit_a_version_without_aggregates(root: Path) -> str:
    return _commit_a_version(root, {"baseline.json": write_object(root, b"{}\n")})


def _commit_a_version_with_aggregates(root: Path) -> str:
    return _commit_a_version(
        root,
        {
            "baseline.json": write_object(root, b"{}\n"),
            AGGREGATES_FILE: write_object(root, _a_small_parquet()),
        },
    )


def test_a_version_whose_tree_holds_no_file_answers_the_ref(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)
    blob = write_object(root, _a_small_parquet())
    write_aggregates_ref(root, commit, blob, expected=UNBORN)

    assert find_aggregates_sha(root, commit) == blob


def test_a_version_whose_tree_holds_the_file_prefers_the_tree(root: Path) -> None:
    commit = _commit_a_version_with_aggregates(root)
    in_tree = find_aggregates_sha(root, commit)
    write_aggregates_ref(root, commit, write_object(root, b"other"), expected=UNBORN)

    assert find_aggregates_sha(root, commit) == in_tree


def test_a_version_with_neither_answers_nothing(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)

    assert find_aggregates_sha(root, commit) is None


def test_an_empty_file_in_the_ref_answers_as_no_file(root: Path) -> None:
    """A part that could not group the version's values writes an empty parquet, which
    says "tried, and not worked out"."""
    commit = _commit_a_version_without_aggregates(root)
    write_aggregates_ref(root, commit, write_object(root, b""), expected=UNBORN)

    assert find_aggregates_sha(root, commit) is None


def test_the_ref_is_named_for_the_commit(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)

    write_aggregates_ref(root, commit, write_object(root, _a_small_parquet()), expected=UNBORN)

    assert _list_aggregates_refs(root) == [build_aggregates_ref(commit)]


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _list_aggregates_refs(root: Path) -> list[str]:
    return [ref for ref, _ in list_refs(root, AGGREGATES_REFS_PREFIX)]


def _current(warehouse: GitJsonNetworkWarehouse) -> VersionId:
    return warehouse.get_record(KEY).version.version_id


def _add_an_aggregates_ref(root: Path, version: VersionId) -> None:
    write_aggregates_ref(
        root, str(version), write_object(root, _a_small_parquet()), expected=UNBORN
    )


def test_a_deleted_version_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    first = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=first)
    branch = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=first)
    _add_an_aggregates_ref(tmp_path, branch)

    warehouse.delete_version(KEY, branch)

    assert _list_aggregates_refs(tmp_path) == []


def test_a_deleted_network_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    _add_an_aggregates_ref(tmp_path, _current(warehouse))

    warehouse.delete(KEY)

    assert _list_aggregates_refs(tmp_path) == []


def test_a_deleted_project_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    _add_an_aggregates_ref(tmp_path, _current(warehouse))

    GitJsonProjectWarehouse(tmp_path, warehouse).delete(KEY.project, cascade=True)

    assert _list_aggregates_refs(tmp_path) == []
