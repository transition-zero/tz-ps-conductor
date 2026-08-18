"""Tests for migrate_if_needed(): importing an existing JSON-warehouse
directory into git the first time a GIT-configured warehouse is pointed
at it.

Every fixture here seeds the directory through the real JSON adapter. Its
filenames are lossy slugs, so hand-written paths would not exercise the
name a lookup actually uses.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    CorruptRecordError,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound import _git, _migration
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel

PROJECT = "acme"
NETWORK = "baseline"
KEY = NetworkKey(project=PROJECT, name=NETWORK)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _seed(root: Path, *, project: str = PROJECT, names: tuple[str, ...] = (NETWORK,)) -> None:
    networks = JsonNetworkWarehouse(root)
    projects = JsonProjectWarehouse(root, networks)
    projects.create(ProjectModel(name=project, description="seeded"))
    for name in names:
        projects.add_network(
            NetworkModel(project_name=project, name=name, framework_name="pypsa"),
            title=f"created {name}",
            description="from the json warehouse",
        )


class TestMigratesUnderTheOriginalNames:
    def test_the_network_is_found_by_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJSONNetworkWarehouse(tmp_path).exists(KEY)

    def test_the_network_is_listed_under_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJSONNetworkWarehouse(tmp_path).list() == [KEY]

    def test_the_network_is_read_back_under_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJSONNetworkWarehouse(tmp_path).get_version(KEY).network.network_key == KEY

    def test_the_project_is_found_by_its_original_name(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        networks = GitJSONNetworkWarehouse(tmp_path)
        projects = GitJSONProjectWarehouse(tmp_path, networks)

        assert projects.get(PROJECT).description == "seeded"
        assert projects.list_networks(PROJECT) == [KEY]

    def test_a_name_that_needs_encoding_survives(self, tmp_path: Path) -> None:
        awkward = "a name\\with:everything*"
        _seed(tmp_path, project=awkward, names=(awkward,))

        warehouse = GitJSONNetworkWarehouse(tmp_path)

        assert warehouse.list() == [NetworkKey(project=awkward, name=awkward)]

    def test_the_stored_version_metadata_is_preserved(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        history = GitJSONNetworkWarehouse(tmp_path).get_history(KEY)

        assert [(info.title, info.description) for info in history] == [
            ("created baseline", "from the json warehouse")
        ]

    def test_the_migrated_file_still_holds_a_readable_record(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        GitJSONNetworkWarehouse(tmp_path)

        assert JsonNetworkWarehouse(tmp_path).get_version(KEY).network.network_key == KEY

    def test_the_migrated_file_names_the_version_git_now_holds(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        git_version = GitJSONNetworkWarehouse(tmp_path).get_history(KEY)[0].version_id

        assert JsonNetworkWarehouse(tmp_path).get_history(KEY)[0].version_id == git_version


class TestResume:
    def test_a_failure_part_way_through_leaves_the_rest_for_a_later_run(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _seed(tmp_path, names=("a", "b", "c"))
        migrate_one = _migration._migrate_network_file
        seen: list[Path] = []

        def fails_on_the_second(root: Path, path: Path) -> None:
            seen.append(path)
            if len(seen) == 2:
                raise RuntimeError("interrupted")
            migrate_one(root, path)

        monkeypatch.setattr(_migration, "_migrate_network_file", fails_on_the_second)
        with pytest.raises(RuntimeError):
            GitJSONNetworkWarehouse(tmp_path)
        monkeypatch.undo()

        assert GitJSONNetworkWarehouse(tmp_path).list() == [
            NetworkKey(project=PROJECT, name=name) for name in ("a", "b", "c")
        ]

    def test_an_interrupted_run_records_no_completion_marker(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _seed(tmp_path, names=("a", "b"))

        def always_fails(root: Path, path: Path) -> None:
            raise RuntimeError("interrupted")

        monkeypatch.setattr(_migration, "_migrate_network_file", always_fails)
        with pytest.raises(RuntimeError):
            GitJSONNetworkWarehouse(tmp_path)

        assert _git.resolve_ref(tmp_path, _git.migration_marker_ref()) is None

    def test_a_completed_run_records_a_marker(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        GitJSONNetworkWarehouse(tmp_path)

        assert _git.resolve_ref(tmp_path, _git.migration_marker_ref()) is not None

    def test_a_completed_migration_is_not_run_again(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        warehouse = GitJSONNetworkWarehouse(tmp_path)
        warehouse.delete(KEY)

        assert not GitJSONNetworkWarehouse(tmp_path).exists(KEY)

    def test_an_already_imported_record_is_not_imported_twice(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        GitJSONNetworkWarehouse(tmp_path)
        _git.delete_ref(tmp_path, _git.migration_marker_ref())

        assert len(GitJSONNetworkWarehouse(tmp_path).get_history(KEY)) == 1


class TestNothingToDo:
    def test_does_nothing_for_an_empty_new_repo(self, tmp_path: Path) -> None:
        _git.ensure_repo(tmp_path)

        _migration.migrate_if_needed(tmp_path)

        assert _git.list_refs(tmp_path, "refs/tz-ps-warehouse/") == []

    def test_a_file_that_is_not_a_record_stops_the_import(self, tmp_path: Path) -> None:
        # Matches what the JSON adapter does with the same file: neither
        # backend passes over it, and no marker claims a finished import.
        _seed(tmp_path)
        stray = tmp_path / "networks" / "acme-822b33ad87c1" / "stray-000000000000.json"
        stray.write_text(json.dumps({"not": "a record"}), encoding="utf-8")

        with pytest.raises(CorruptRecordError):
            GitJSONNetworkWarehouse(tmp_path)
        assert _git.resolve_ref(tmp_path, _git.migration_marker_ref()) is None
