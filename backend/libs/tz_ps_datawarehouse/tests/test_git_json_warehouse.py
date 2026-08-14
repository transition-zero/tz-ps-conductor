"""Contract tests for GitJSONNetworkWarehouse: create/update/get/diff/
delete/delete_version/exists/get_history/list, plus the git-specific
branching behaviour the JSON adapter can't have (deriving a new version
from a non-tip ancestor, and history surviving that).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    GitNotInstalledError,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, VersionId


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _json_projects(root: Path) -> JsonProjectWarehouse:
    return JsonProjectWarehouse(root, JsonNetworkWarehouse(root))


def _record_git_subcommands(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The subcommands run from here on, in order, still running each for real."""
    subcommands: list[str] = []
    real_run_git = _git.run_git

    def _counting_run_git(args: list[str], **kwargs: object) -> bytes:
        subcommands.append(args[0])
        return real_run_git(args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(_git, "run_git", _counting_run_git)
    return subcommands


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJSONNetworkWarehouse:
    return GitJSONNetworkWarehouse(tmp_path)


class TestConstruction:
    def test_raises_when_git_is_not_installed(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(_git.shutil, "which", lambda _name: None)  # type: ignore[attr-defined]
        with pytest.raises(GitNotInstalledError):
            GitJSONNetworkWarehouse(tmp_path)

    def test_migrates_an_existing_json_warehouse_directory_on_construction(
        self, tmp_path: Path
    ) -> None:
        network_path = tmp_path / "networks" / "acme" / "baseline.json"
        network_path.parent.mkdir(parents=True)
        network_path.write_text(
            json.dumps(
                {
                    "version": {
                        "version_id": "old-id",
                        "version_number": 1,
                        "title": "v1",
                        "description": "",
                        "created_at": "2024-05-01T12:00:00+00:00",
                        "parent_version_id": None,
                    },
                    "network": {
                        "name": "baseline",
                        "project_name": "acme",
                        "framework_name": "pypsa",
                    },
                }
            ),
            encoding="utf-8",
        )

        warehouse = GitJSONNetworkWarehouse(tmp_path)

        assert warehouse.exists(NetworkKey(project="acme", name="baseline"))
        history = warehouse.get_history(NetworkKey(project="acme", name="baseline"))
        assert len(history) == 1
        assert history[0].title == "v1"


class TestInsert:
    def test_insert_stores_the_first_version(self, warehouse: GitJSONNetworkWarehouse) -> None:
        info = warehouse._insert(_network(), title="v1")
        assert info.version_number == 1
        assert info.parent_version_id is None
        assert warehouse.get(_network().network_key) == _network()

    def test_insert_writes_a_mirror_the_json_adapter_can_read(
        self, tmp_path: Path, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        assert JsonNetworkWarehouse(tmp_path).exists(_network().network_key)

    def test_insert_twice_raises_already_exists(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(), title="v1")
        with pytest.raises(NetworkAlreadyExistsError):
            warehouse._insert(_network(), title="v1")


class TestRefWritesAreAtomic:
    def test_a_rejected_ref_write_leaves_no_half_created_network(
        self, tmp_path: Path, warehouse: GitJSONNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # A version ref without its current ref would read as an absent
        # network whose data is still on disk, so the pair goes in together.
        def rejected(root: Path, updates: list[tuple[str, str]]) -> None:
            raise GitCommandError(["update-ref", "--stdin"], 1, "interrupted")

        monkeypatch.setattr(_git, "update_refs", rejected)

        with pytest.raises(GitCommandError):
            warehouse._insert(_network(), title="v1")

        monkeypatch.undo()
        assert _git.list_refs(tmp_path, _git.network_ref_glob_prefix()) == []


class TestUpdate:
    def test_update_creates_a_new_version_from_the_tip(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        first = warehouse._insert(_network(), title="v1")
        second = warehouse.update(_network(), title="v2")
        assert second.version_number == 2
        assert second.parent_version_id == first.version_id

    def test_update_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.update(_network(), title="v1")

    def test_update_with_unknown_parent_version_raises(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.update(_network(), title="v2", parent_version_id=VersionId("nope"))

    def test_update_can_branch_from_a_non_tip_version(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")  # becomes the tip
        v3 = warehouse.update(_network(), title="v3 (from v1)", parent_version_id=v1.version_id)
        assert v3.parent_version_id == v1.version_id
        assert v3.version_number == 2  # 1 + v1's version_number, not 1 + tip's


class TestGet:
    def test_get_returns_the_current_version_by_default(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        assert warehouse.get(_network().network_key) == _network()

    def test_get_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get(_network().network_key)

    def test_get_a_specific_version_id(self, warehouse: GitJSONNetworkWarehouse) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        assert warehouse.get(_network().network_key, version_id=v1.version_id) == _network()

    def test_get_unknown_version_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.get(_network().network_key, version_id=VersionId("nope"))


class TestGetVersion:
    def test_reports_the_current_version_by_default(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")
        stored = warehouse.get_version(_network().network_key)
        assert (stored.network, stored.version) == (_network(), v2)

    def test_reports_the_version_a_named_id_names(self, warehouse: GitJSONNetworkWarehouse) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        stored = warehouse.get_version(_network().network_key, version_id=v1.version_id)
        assert stored.version == v1

    def test_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get_version(_network().network_key)

    def test_unknown_version_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.get_version(_network().network_key, version_id=VersionId("nope"))


class TestDiff:
    def test_diff_reports_no_changes_for_identical_content(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        diff = warehouse.diff(_network())
        assert diff.added_components == ()
        assert diff.removed_components == ()
        assert diff.changed_components == ()


class TestGetHistory:
    def test_get_history_lists_versions_oldest_first(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")
        history = warehouse.get_history(_network().network_key)
        assert [v.version_id for v in history] == [v1.version_id, v2.version_id]

    def test_get_history_includes_an_abandoned_branch(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")  # superseded below
        v3 = warehouse.update(_network(), title="v3 (from v1)", parent_version_id=v1.version_id)
        history_ids = {v.version_id for v in warehouse.get_history(_network().network_key)}
        assert history_ids == {v1.version_id, v2.version_id, v3.version_id}

    def test_get_history_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get_history(_network().network_key)


class TestDeleteVersion:
    def test_deletes_an_abandoned_leaf(self, warehouse: GitJSONNetworkWarehouse) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")
        warehouse.update(_network(), title="v3 (from v1)", parent_version_id=v1.version_id)
        warehouse.delete_version(_network().network_key, v2.version_id)
        remaining = {v.version_id for v in warehouse.get_history(_network().network_key)}
        assert v2.version_id not in remaining

    def test_raises_last_version_error_for_the_only_version(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        with pytest.raises(LastVersionError):
            warehouse.delete_version(_network().network_key, v1.version_id)

    def test_raises_when_another_version_derives_from_it(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        with pytest.raises(VersionHasDerivedVersionsError):
            warehouse.delete_version(_network().network_key, v1.version_id)

    def test_raises_when_deleting_the_current_version(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")
        with pytest.raises(CurrentVersionCannotBeDeletedError):
            warehouse.delete_version(_network().network_key, v2.version_id)

    def test_unknown_version_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(), title="v1")
        with pytest.raises(UnknownVersionError):
            warehouse.delete_version(_network().network_key, VersionId("nope"))

    def test_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.delete_version(_network().network_key, VersionId("nope"))


class TestDelete:
    def test_delete_removes_the_network_and_its_mirror_file(
        self, tmp_path: Path, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        warehouse.delete(_network().network_key)
        assert not warehouse.exists(_network().network_key)
        assert not JsonNetworkWarehouse(tmp_path).exists(_network().network_key)

    def test_delete_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.delete(_network().network_key)


class TestExists:
    def test_exists_reflects_creation(self, warehouse: GitJSONNetworkWarehouse) -> None:
        key = _network().network_key
        assert not warehouse.exists(key)
        warehouse._insert(_network(), title="v1")
        assert warehouse.exists(key)

    def test_false_for_a_path_traversal_key(self, warehouse: GitJSONNetworkWarehouse) -> None:
        assert not warehouse.exists(NetworkKey(project="..", name="baseline"))


class TestListing:
    def test_list_all_across_projects(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(project="acme", name="a"), title="v1")
        warehouse._insert(_network(project="acme", name="b"), title="v1")
        warehouse._insert(_network(project="other", name="c"), title="v1")
        assert warehouse.list() == [
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="acme", name="b"),
            NetworkKey(project="other", name="c"),
        ]

    def test_list_filtered_by_project(self, warehouse: GitJSONNetworkWarehouse) -> None:
        warehouse._insert(_network(project="acme", name="a"), title="v1")
        warehouse._insert(_network(project="other", name="c"), title="v1")
        assert warehouse.list("acme") == [NetworkKey(project="acme", name="a")]

    def test_list_filtered_by_invalid_project_returns_empty(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        assert warehouse.list("../../etc") == []

    def test_list_runs_one_git_command_per_network(
        self, warehouse: GitJSONNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        for name in ("a", "b", "c"):
            warehouse._insert(_network(name=name), title="v1")
        subcommands = _record_git_subcommands(monkeypatch)
        warehouse.list()
        assert subcommands == ["for-each-ref", "cat-file", "cat-file", "cat-file"]

    def test_list_records_walks_back_for_the_creation_time_that_list_does_not(
        self, warehouse: GitJSONNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        warehouse._insert(_network(name="a"), title="v1")
        subcommands = _record_git_subcommands(monkeypatch)
        warehouse.list_records()
        assert subcommands.count("rev-list") == 1


class TestRecords:
    def test_get_record_reports_the_current_version(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(), title="v1")
        v2 = warehouse.update(_network(), title="v2")
        record = warehouse.get_record(_network().network_key)
        assert record.key == _network().network_key
        assert record.framework_name == "pypsa"
        assert record.current_version.version_id == v2.version_id

    def test_get_record_reports_the_first_version_as_the_creation_time(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        assert warehouse.get_record(_network().network_key).created_at == v1.created_at

    def test_a_branch_off_an_older_version_keeps_the_creation_time(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        v1 = warehouse._insert(_network(), title="v1")
        warehouse.update(_network(), title="v2")
        warehouse.update(_network(), title="v3 (from v1)", parent_version_id=v1.version_id)
        assert warehouse.get_record(_network().network_key).created_at == v1.created_at

    def test_get_record_unknown_network_raises(self, warehouse: GitJSONNetworkWarehouse) -> None:
        with pytest.raises(UnknownNetworkError):
            warehouse.get_record(_network().network_key)

    def test_list_records_covers_the_same_networks_as_list(
        self, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        warehouse._insert(_network(project="acme", name="a"), title="v1")
        warehouse._insert(_network(project="other", name="c"), title="v1")
        assert [record.key for record in warehouse.list_records()] == warehouse.list()
        assert [record.key for record in warehouse.list_records("acme")] == warehouse.list("acme")


def _project(name: str = "acme", description: str = "") -> ProjectModel:
    return ProjectModel(name=name, description=description)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, warehouse: GitJSONNetworkWarehouse
) -> GitJSONProjectWarehouse:
    return GitJSONProjectWarehouse(tmp_path, warehouse)


class TestProjectConstruction:
    def test_migrates_existing_projects_when_constructed_first(self, tmp_path: Path) -> None:
        # Unlike the `project_warehouse` fixture (which shares tmp_path with
        # an already-constructed `warehouse`), this constructs
        # GitJSONProjectWarehouse as the *first* thing to touch tmp_path -
        # exercising its own migrate_if_needed() call, not just
        # GitJSONNetworkWarehouse's.
        project_path = tmp_path / "projects" / "acme.json"
        project_path.parent.mkdir(parents=True)
        project_path.write_text(
            json.dumps({"name": "acme", "description": "Acme's networks"}), encoding="utf-8"
        )

        networks = GitJSONNetworkWarehouse(tmp_path / "elsewhere")
        project_warehouse = GitJSONProjectWarehouse(tmp_path, networks)

        assert project_warehouse.get("acme").description == "Acme's networks"


class TestProjectCreate:
    def test_create_stores_the_project(self, project_warehouse: GitJSONProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme").description == "Acme's networks"

    def test_create_writes_a_mirror_the_json_adapter_can_read(
        self, tmp_path: Path, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        assert _json_projects(tmp_path).exists("acme")

    def test_create_twice_raises_already_exists(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.create(_project())

    def test_allows_creating_the_unassigned_project_explicitly(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="", description="catch-all"))
        assert project_warehouse.get("").description == "catch-all"


class TestProjectUpdate:
    def test_update_changes_description(self, project_warehouse: GitJSONProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Original"))
        project_warehouse.update(_project(description="Updated"))
        assert project_warehouse.get("acme").description == "Updated"

    def test_update_unknown_project_raises(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.update(_project())


class TestProjectGet:
    def test_get_unknown_project_raises(self, project_warehouse: GitJSONProjectWarehouse) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.get("acme")

    def test_get_materializes_the_unassigned_project(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        assert project_warehouse.get("").name == ""


class TestProjectDelete:
    def test_delete_removes_the_project_and_its_mirror_file(
        self, tmp_path: Path, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")
        assert not _json_projects(tmp_path).exists("acme")

    def test_delete_unknown_project_raises(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.delete("acme")

    def test_delete_with_networks_raises(
        self, project_warehouse: GitJSONProjectWarehouse, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")


class TestProjectExists:
    def test_unassigned_project_always_exists(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        assert project_warehouse.exists("")

    def test_exists_reflects_creation(self, project_warehouse: GitJSONProjectWarehouse) -> None:
        assert not project_warehouse.exists("acme")
        project_warehouse.create(_project())
        assert project_warehouse.exists("acme")

    def test_false_for_a_path_traversal_name(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        assert not project_warehouse.exists("../../etc/passwd")


class TestProjectAddNetwork:
    def test_add_network_creates_the_first_version(
        self, project_warehouse: GitJSONProjectWarehouse, warehouse: GitJSONNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = project_warehouse.add_network(_network(), title="v1")
        assert info.version_number == 1
        assert warehouse.exists(_network().network_key)

    def test_add_network_unknown_project_raises(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.add_network(_network(project="ghost"), title="v1")


class TestProjectListNetworks:
    def test_list_networks_for_a_project(self, project_warehouse: GitJSONProjectWarehouse) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        assert project_warehouse.list_networks("acme") == [_network().network_key]

    def test_list_networks_unknown_project_raises(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        with pytest.raises(UnknownProjectError):
            project_warehouse.list_networks("ghost")


class TestProjectListing:
    def test_list_returns_created_projects_sorted_by_name(
        self, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="zeta"))
        project_warehouse.create(_project(name="alpha"))
        assert [p.name for p in project_warehouse.list()] == ["alpha", "zeta"]

    def test_list_skips_non_current_refs_under_the_projects_prefix(
        self, tmp_path: Path, project_warehouse: GitJSONProjectWarehouse
    ) -> None:
        # Projects have no version-history ref namespace today (unlike
        # networks' versions/<id> refs), but list() defensively skips any
        # non-"/current" ref under refs/tz-ps-warehouse/projects/ rather
        # than assuming every matching ref is a project's current pointer.
        project_warehouse.create(_project(name="acme"))
        identity = _git.resolve_commit_identity(tmp_path)
        blob_sha = _git.hash_object(tmp_path, b"{}")
        tree_sha = _git.write_single_entry_tree(tmp_path, "stray.json", blob_sha)
        commit_sha = _git.commit_tree(tmp_path, tree_sha, None, "stray", "", 1, identity)
        stray_ref = f"{_git.project_ref_glob_prefix()}stray/not-current"
        _git.update_ref(tmp_path, stray_ref, commit_sha)

        assert [p.name for p in project_warehouse.list()] == ["acme"]
