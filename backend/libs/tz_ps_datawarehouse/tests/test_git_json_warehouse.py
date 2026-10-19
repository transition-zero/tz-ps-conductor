"""Contract tests for GitJsonNetworkWarehouse: create/update/get/diff/
delete/delete_version/exists/list_versions/list, plus the git-specific
branching behaviour the JSON adapter can't have (deriving a new version
from a non-tip ancestor, and history surviving that).
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
    SolveResult,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_project_record_path,
    encode_project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
    _build_segments,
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
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _component(name: str, component_type: str = "Bus", **metadata: Any) -> ComponentModel:
    # `metadata` is Any rather than the scalar union because ComponentModel declares
    # `unmapped` as a dict, and mypy matches **kwargs against every field: a narrower
    # union collides with that field's invariant dict type.
    return ComponentModel(name=name, component_type=component_type, **metadata)


def _solved() -> NetworkModel:
    return NetworkModel(
        project_name="acme", name="baseline", framework_name="pypsa", status=NetworkStatus.SUCCEEDED
    )


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    return GitJsonNetworkWarehouse(tmp_path)


class TestAListingSurvivesAnUnreadableRecord:
    """A listing reports a key, a framework and a timestamp.

    Reaching those by validating the whole document means one network stored in a
    shape the current model refuses takes the whole listing with it, and the
    healthy networks become invisible too.
    """

    @staticmethod
    def _plant_a_legacy_record(
        warehouse: GitJsonNetworkWarehouse,
        root: Path,
        *,
        drop: str | None = None,
        null: str | None = None,
    ) -> None:
        """Commit a blob the current model refuses.

        By default it carries a parameter field the model no longer declares, which
        leaves the identity readable. ``drop`` removes a top-level field instead, and
        ``null`` sets one to null, so the identity is unreadable too.
        """
        # Ref path segments are name-plus-hash, and the blob is named by the same
        # segment, so both come from the adapter's own encoding rather than a guess.
        from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
            git_json_network_warehouse,
        )

        key = NetworkKey(project="acme", name="baseline")
        project_segment, name_segment = git_json_network_warehouse._build_segments(key)
        ref = GitJsonNetworkWarehouse.build_network_current_ref(project_segment, name_segment)
        parent = _git.find_ref_sha(root, ref)
        assert parent is not None
        entry = f"{name_segment}.json"
        stored = json.loads(_git.read_blob_at_path(root, parent, entry))
        if drop is not None:
            del stored[drop]
        elif null is not None:
            stored[null] = None
        else:
            stored["parameters"] = [
                {
                    "component_type": "Generator",
                    "component_name": "solar",
                    "attribute": "p_max_pu",
                    "values": [0.1, 0.2],
                    "coordinates": {"region": "R1"},
                }
            ]
        tree = _git.write_tree(
            root, {entry: _git.write_object(root, (json.dumps(stored, indent=2) + "\n").encode())}
        )
        commit = _git.commit_tree(root, tree, parent, "legacy", "", 2)
        _git.update_refs(root, [_git.RefUpdate(ref, commit, parent)])

    def test_the_record_listing_still_reports_it(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path)

        records = warehouse.list_records("acme")

        assert [record.key.name for record in records] == ["baseline"]
        assert records[0].framework_name == "pypsa"

    def test_the_key_listing_still_reports_it(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path)

        assert warehouse.list("acme") == [NetworkKey(project="acme", name="baseline")]

    def test_a_record_refused_for_an_identity_field_is_still_reported_as_corrupt(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        """The metadata read cannot be the recovery path for every refusal.

        When what the model refused is an identity field, reading the metadata
        fails for the same reason, so a handler that recovers by reading metadata
        lets a raw validation error escape: no corrupt-record answer, no warning
        logged, and the transport reports a generic internal error.
        """
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path, drop="framework_name")

        with pytest.raises(CorruptRecordError):
            warehouse.get_version(NetworkKey(project="acme", name="baseline"))

    def test_a_listing_of_a_record_with_no_readable_identity_reports_corruption(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path, drop="framework_name")

        with pytest.raises(CorruptRecordError):
            warehouse.list_records("acme")

    def test_a_null_framework_name_is_corrupt_to_every_read_of_the_record(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path, null="framework_name")
        key = NetworkKey(project="acme", name="baseline")

        with pytest.raises(CorruptRecordError):
            warehouse.list("acme")
        with pytest.raises(CorruptRecordError):
            warehouse.list_records("acme")
        with pytest.raises(CorruptRecordError):
            warehouse.get_record(key)

    def test_loading_it_still_fails(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        # Metadata reads tolerate it; using the network must not. Reported as a
        # corrupt record naming the network, the same answer the file-backed adapter
        # gives, rather than as a raw validation error.
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path)

        with pytest.raises(CorruptRecordError, match="acme/baseline"):
            warehouse.get_version(NetworkKey(project="acme", name="baseline"))


class TestConstruction:
    def test_raises_when_git_is_not_installed(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(_git.shutil, "which", lambda _name: None)  # type: ignore[attr-defined]
        with pytest.raises(GitNotInstalledError):
            GitJsonNetworkWarehouse(tmp_path)

    def test_migrates_an_existing_json_warehouse_directory_on_construction(
        self, tmp_path: Path
    ) -> None:
        network_path = build_network_record_path(tmp_path, "acme", "baseline")
        network_path.parent.mkdir(parents=True)
        network_path.write_text(
            json.dumps(
                {
                    "created_at": "2024-05-01T12:00:00+00:00",
                    "network": {
                        "name": "baseline",
                        "project_name": "acme",
                        "framework_name": "pypsa",
                    },
                }
            ),
            encoding="utf-8",
        )

        warehouse = GitJsonNetworkWarehouse(tmp_path)

        assert warehouse.exists(NetworkKey(project="acme", name="baseline"))
        history = warehouse.list_versions(NetworkKey(project="acme", name="baseline"))
        assert len(history) == 1
        # The source file never stored a title/description, so the migrated
        # commit carries the fixed, empty values.
        assert history[0].title == ""


class TestInsert:
    def test_insert_stores_the_first_version(self, warehouse: GitJsonNetworkWarehouse) -> None:
        info = warehouse._create_the_first_version(_network(), title="v1")
        assert info.version_number == 1
        assert info.parent_version_id is None
        assert warehouse.get_version(_network().network_key).network == _network()

    def test_insert_twice_raises_already_exists(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        with pytest.raises(NetworkAlreadyExistsError):
            warehouse._create_the_first_version(_network(), title="v1")


class TestRefWritesAreAtomic:
    def test_a_rejected_ref_write_leaves_no_half_created_network(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # A version ref without its current ref would read as an absent
        # network whose data is still on disk, so the pair goes in together.
        def rejected(root: Path, updates: list[_git.RefUpdate]) -> None:
            raise GitCommandError(["update-ref", "--stdin"], 1, "interrupted")

        monkeypatch.setattr(_git, "update_refs", rejected)

        with pytest.raises(GitCommandError):
            warehouse._create_the_first_version(_network(), title="v1")

        monkeypatch.undo()
        assert _git.list_refs(tmp_path, GitJsonNetworkWarehouse.build_networks_ref()) == []
        assert not build_network_record_path(tmp_path, "acme", "baseline").exists()


class TestUpdate:
    def test_update_creates_a_new_version_from_the_tip(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        first = warehouse._create_the_first_version(_network(), title="v1")
        second = warehouse.update(KEY, _network(), "v2")
        assert second.version_number == 2
        assert second.parent_version_id == first.version_id

    def test_update_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.update(KEY, _network(), "v1")

    def test_update_with_unknown_parent_version_raises(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        with pytest.raises(VersionNotFoundError):
            warehouse.update(KEY, _network(), "v2", parent_version_id=VersionId("nope"))

    def test_update_can_branch_from_a_non_tip_version(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")  # becomes the tip
        v3 = warehouse.update(KEY, _network(), "v3 (from v1)", parent_version_id=v1.version_id)
        assert v3.parent_version_id == v1.version_id
        assert v3.version_number == 2  # 1 + v1's version_number, not 1 + tip's


# Git finds a ref whatever its case on macOS and Windows, and reads revision syntax.
_RESPELLINGS = [
    pytest.param(str.upper, id="upper-case"),
    pytest.param(lambda version_id: f"{version_id}^0", id="revision-suffix"),
]


class TestGetVersion:
    def test_reports_the_current_version_by_default(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        stored = warehouse.get_version(_network().network_key)
        assert (stored.network, stored.version) == (_network(), v2)

    def test_reports_the_version_a_named_id_names(self, warehouse: GitJsonNetworkWarehouse) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        stored = warehouse.get_version(_network().network_key, version_id=v1.version_id)
        assert (stored.network, stored.version) == (_network(), v1)

    def test_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.get_version(_network().network_key)

    def test_unknown_version_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        with pytest.raises(VersionNotFoundError):
            warehouse.get_version(_network().network_key, version_id=VersionId("nope"))

    @pytest.mark.parametrize("respell", _RESPELLINGS)
    def test_a_respelt_version_id_raises(
        self, warehouse: GitJsonNetworkWarehouse, respell: Callable[[str], str]
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionNotFoundError):
            warehouse.get_version(KEY, version_id=VersionId(respell(str(v2.version_id))))


class TestDiff:
    def test_diff_reports_no_changes_for_identical_content(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        diff = warehouse.build_diff(_network())
        assert diff.added_components == ()
        assert diff.removed_components == ()
        assert diff.changed_components == ()


class TestListVersions:
    def test_list_versions_lists_versions_oldest_first(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        history = warehouse.list_versions(_network().network_key)
        assert [v.version_id for v in history] == [v1.version_id, v2.version_id]

    def test_list_versions_includes_an_abandoned_branch(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")  # superseded below
        v3 = warehouse.update(KEY, _network(), "v3 (from v1)", parent_version_id=v1.version_id)
        history_ids = {v.version_id for v in warehouse.list_versions(_network().network_key)}
        assert history_ids == {v1.version_id, v2.version_id, v3.version_id}

    def test_list_versions_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.list_versions(_network().network_key)

    def test_solves_within_one_second_are_ordered_by_the_write(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, warehouse)
        projects.create(ProjectModel(name="acme"))
        read = warehouse.add(_network(), "create network")

        written = [
            warehouse.update(
                KEY,
                SolveResult(
                    RunAttempt(run_id=f"R{attempt}", attempt_id=f"J{attempt}"),
                    build_solved_handover().handover,
                ),
                f"results of R{attempt}",
                parent_version_id=read.version_id,
            )
            for attempt in range(1, 5)
        ]

        history = warehouse.list_versions(_network().network_key)
        authored = [info.version_id for info in history if info.authoring_run_id is not None]
        assert authored == [info.version_id for info in written]


class TestDeleteVersion:
    def test_deletes_an_abandoned_leaf(self, warehouse: GitJsonNetworkWarehouse) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        warehouse.update(KEY, _network(), "v3 (from v1)", parent_version_id=v1.version_id)
        warehouse.delete_version(_network().network_key, v2.version_id)
        remaining = {v.version_id for v in warehouse.list_versions(_network().network_key)}
        assert v2.version_id not in remaining

    def test_raises_last_version_error_for_the_only_version(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        with pytest.raises(LastVersionError):
            warehouse.delete_version(_network().network_key, v1.version_id)

    def test_raises_when_another_version_derives_from_it(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionHasDerivedVersionsError):
            warehouse.delete_version(_network().network_key, v1.version_id)

    def test_raises_when_deleting_the_current_version(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        with pytest.raises(CurrentVersionCannotBeDeletedError):
            warehouse.delete_version(_network().network_key, v2.version_id)

    def test_unknown_version_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        with pytest.raises(VersionNotFoundError):
            warehouse.delete_version(_network().network_key, VersionId("nope"))

    @pytest.mark.parametrize("respell", _RESPELLINGS)
    def test_a_respelt_version_id_raises(
        self, warehouse: GitJsonNetworkWarehouse, respell: Callable[[str], str]
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionNotFoundError):
            warehouse.delete_version(KEY, VersionId(respell(str(v2.version_id))))
        assert warehouse.get_version(KEY).version == v2

    def test_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.delete_version(_network().network_key, VersionId("nope"))


class TestDelete:
    def test_delete_removes_the_network(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        warehouse.delete(_network().network_key)
        assert not warehouse.exists(_network().network_key)

    def test_delete_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.delete(_network().network_key)

    def test_delete_unknown_network_leaves_a_shared_mirror_record(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        mirror = JsonNetworkWarehouse(tmp_path)
        mirror._create_the_first_version(_network(), title="outside git")

        with pytest.raises(NetworkNotFoundError):
            warehouse.delete(_network().network_key)

        assert mirror.exists(_network().network_key)


class TestExists:
    def test_exists_reflects_creation(self, warehouse: GitJsonNetworkWarehouse) -> None:
        key = _network().network_key
        assert not warehouse.exists(key)
        warehouse._create_the_first_version(_network(), title="v1")
        assert warehouse.exists(key)

    def test_false_for_a_path_traversal_key(self, warehouse: GitJsonNetworkWarehouse) -> None:
        assert not warehouse.exists(NetworkKey(project="..", name="baseline"))


class TestListing:
    def test_list_all_across_projects(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(project="acme", name="a"), title="v1")
        warehouse._create_the_first_version(_network(project="acme", name="b"), title="v1")
        warehouse._create_the_first_version(_network(project="other", name="c"), title="v1")
        assert warehouse.list() == [
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="acme", name="b"),
            NetworkKey(project="other", name="c"),
        ]

    def test_list_filtered_by_project(self, warehouse: GitJsonNetworkWarehouse) -> None:
        warehouse._create_the_first_version(_network(project="acme", name="a"), title="v1")
        warehouse._create_the_first_version(_network(project="other", name="c"), title="v1")
        assert warehouse.list("acme") == [NetworkKey(project="acme", name="a")]

    def test_list_filtered_by_invalid_project_returns_empty(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        assert warehouse.list("../../etc") == []


class TestAWarehouseSeesAnotherWritersVersion:
    def test_every_read_answers_the_version_another_warehouse_wrote_since(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        warehouse.get_version(KEY)
        warehouse.get_record(KEY)
        warehouse.list_versions(KEY)
        changed = _network().model_copy(update={"components": [_component("bus0")]})

        # Act
        written = GitJsonNetworkWarehouse(tmp_path).update(KEY, changed, "v2")

        # Assert
        assert warehouse.get_version(KEY).version == written
        assert warehouse.get_version(KEY).network == changed
        assert warehouse.get_record(KEY).version == written
        assert warehouse.list_versions(KEY)[-1] == written


def _count_ref_reads(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    read: list[str] = []
    real = subprocess.run

    def _counting(args: list[str], *rest: Any, **kwargs: Any) -> Any:
        if args[:2] in (["git", "rev-parse"], ["git", "for-each-ref"]):
            read.append(args[1])
        return real(args, *rest, **kwargs)

    monkeypatch.setattr(subprocess, "run", _counting)
    return read


class TestASaveReadsItsRefsOncePerStep:
    """Once to prepare the save and once under the network lock, however many refs each
    step checks."""

    def test_an_update_naming_its_parent(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        changed = _network().model_copy(update={"components": [_component("bus0")]})
        read = _count_ref_reads(monkeypatch)

        # Act
        warehouse.update(
            KEY,
            changed,
            "v2",
            parent_version_id=v1.version_id,
            expected_version_id=v1.version_id,
        )

        # Assert
        assert len(read) == 2

    def test_a_first_version(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        GitJsonProjectWarehouse(tmp_path, warehouse).create(_project())
        read = _count_ref_reads(monkeypatch)

        # Act
        warehouse.add(_network(), "v1")

        # Assert
        assert len(read) == 2


def _record_config_reads(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    reads: list[list[str]] = []
    real = subprocess.run

    def _recording(args: list[str], *rest: Any, **kwargs: Any) -> Any:
        if args[:2] == ["git", "config"]:
            reads.append(args)
        return real(args, *rest, **kwargs)

    monkeypatch.setattr(subprocess, "run", _recording)
    return reads


class TestAWarehouseReadsItsCommitIdentityOnce:
    def test_across_both_adapters_and_every_write(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        projects = GitJsonProjectWarehouse(tmp_path, warehouse)
        _run_git(tmp_path, "config", "user.name", "Ada Lovelace")
        _run_git(tmp_path, "config", "user.email", "ada@example.com")
        reads = _record_config_reads(monkeypatch)

        # Act
        projects.create(_project())
        first = warehouse.add(_network(), "v1")
        second = warehouse.update(KEY, _network(), "v2", parent_version_id=first.version_id)
        projects.update(_project(description="2035 pathways"))

        # Assert
        assert len(reads) == 1
        project_tip = _git.find_ref_sha(
            tmp_path,
            GitJsonProjectWarehouse.build_project_current_ref(encode_project_segment("acme")),
        )
        assert project_tip is not None
        assert {
            _run_git(tmp_path, "log", "-1", "--format=%an <%ae>|%cn <%ce>", sha).strip()
            for sha in (str(first.version_id), str(second.version_id), project_tip)
        } == {"Ada Lovelace <ada@example.com>|Ada Lovelace <ada@example.com>"}


def _record_ref_patterns(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    patterns: list[str] = []
    real = subprocess.run

    def _recording(args: list[str], *rest: Any, **kwargs: Any) -> Any:
        if args[:2] == ["git", "for-each-ref"]:
            patterns.extend(arg for arg in args[2:] if not arg.startswith("--"))
        return real(args, *rest, **kwargs)

    monkeypatch.setattr(subprocess, "run", _recording)
    return patterns


class TestAReadNamesTheRefsItNeeds:
    """A read of the current version must not list the network's version refs, whose
    number grows with its history."""

    def test_a_read_of_the_current_version(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        patterns = _record_ref_patterns(monkeypatch)

        # Act
        warehouse.get_version(KEY)

        # Assert
        assert patterns
        assert not [pattern for pattern in patterns if pattern.endswith("/")]

    def test_an_update_naming_its_parent(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        patterns = _record_ref_patterns(monkeypatch)

        # Act
        warehouse.update(KEY, _network(), "v3", parent_version_id=v1.version_id)

        # Assert
        assert not [pattern for pattern in patterns if pattern.endswith("/")]
        assert any(pattern.endswith(f"/versions/{v1.version_id}") for pattern in patterns)


class TestRecords:
    def test_get_record_reports_the_current_version(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(), title="v1")
        v2 = warehouse.update(KEY, _network(), "v2")
        record = warehouse.get_record(_network().network_key)
        assert record.key == _network().network_key
        assert record.framework_name == "pypsa"
        assert record.version.version_id == v2.version_id

    def test_get_record_reports_the_first_version_as_the_creation_time(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        assert warehouse.get_record(_network().network_key).created_at == v1.created_at

    def test_a_branch_off_an_older_version_keeps_the_creation_time(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        warehouse.update(KEY, _network(), "v3 (from v1)", parent_version_id=v1.version_id)
        assert warehouse.get_record(_network().network_key).created_at == v1.created_at

    def test_each_network_reports_its_own_creation_time(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        # Arrange
        first = warehouse._create_the_first_version(_network(name="first"), title="v1")
        time.sleep(1.1)  # git dates a commit to the whole second
        second = warehouse._create_the_first_version(_network(name="second"), title="v1")
        warehouse.get_record(NetworkKey(project="acme", name="first"))

        # Act
        found = warehouse.get_record(NetworkKey(project="acme", name="second"))

        # Assert
        assert found.created_at == second.created_at
        assert found.created_at != first.created_at

    def test_a_repeated_get_record_reads_no_commit_again(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        reader = GitJsonNetworkWarehouse(tmp_path)
        reads: list[str] = []

        def counted(name: str) -> Callable[[Path, str], Any]:
            original = getattr(_git, name)

            def read(root: Path, sha: str) -> Any:
                reads.append(name)
                return original(root, sha)

            return read

        for name in ("read_commit_metadata", "_read_root_commit"):
            monkeypatch.setattr(_git, name, counted(name))
        reader.get_record(KEY)
        first_reads = len(reads)

        # Act
        reader.get_record(KEY)

        # Assert
        assert first_reads > 0
        assert len(reads) == first_reads

    def test_get_record_unknown_network_raises(self, warehouse: GitJsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.get_record(_network().network_key)

    def test_list_records_covers_the_same_networks_as_list(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(project="acme", name="a"), title="v1")
        warehouse._create_the_first_version(_network(project="other", name="c"), title="v1")
        assert [record.key for record in warehouse.list_records()] == warehouse.list()
        assert [record.key for record in warehouse.list_records("acme")] == warehouse.list("acme")


def _project(name: str = "acme", description: str = "") -> ProjectModel:
    return ProjectModel(name=name, description=description)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> GitJsonProjectWarehouse:
    return GitJsonProjectWarehouse(tmp_path, warehouse)


class TestProjectConstruction:
    def test_migrates_existing_projects_when_constructed_first(self, tmp_path: Path) -> None:
        # Unlike the `project_warehouse` fixture (which shares tmp_path with
        # an already-constructed `warehouse`), this constructs
        # GitJsonProjectWarehouse as the *first* thing to touch tmp_path -
        # exercising its own migrate_if_needed() call, not just
        # GitJsonNetworkWarehouse's.
        project_path = build_project_record_path(tmp_path, "acme")
        project_path.parent.mkdir(parents=True, exist_ok=True)
        project_path.write_text(
            json.dumps({"name": "acme", "description": "Acme's networks"}), encoding="utf-8"
        )

        networks = GitJsonNetworkWarehouse(tmp_path / "elsewhere")
        project_warehouse = GitJsonProjectWarehouse(tmp_path, networks)

        assert project_warehouse.get("acme").project.description == "Acme's networks"


class TestProjectCreate:
    def test_create_stores_the_project(self, project_warehouse: GitJsonProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme").project.description == "Acme's networks"

    def test_create_twice_raises_already_exists(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.create(_project())

    def test_refuses_creating_the_unassigned_project_explicitly(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with pytest.raises(ReservedProjectError):
            project_warehouse.create(_project(name="", description="catch-all"))
        assert project_warehouse.get("").project.description == ""


class TestProjectUpdate:
    def test_update_changes_description(self, project_warehouse: GitJsonProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Original"))
        project_warehouse.update(_project(description="Updated"))
        assert project_warehouse.get("acme").project.description == "Updated"

    def test_update_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.update(_project())


class TestProjectGet:
    def test_get_unknown_project_raises(self, project_warehouse: GitJsonProjectWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.get("acme")

    def test_get_materializes_the_unassigned_project(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        assert project_warehouse.get("").project.name == ""


class TestProjectDelete:
    def test_delete_removes_the_project(self, project_warehouse: GitJsonProjectWarehouse) -> None:
        project_warehouse.create(_project())
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")

    def test_delete_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.delete("acme")

    def test_delete_unknown_project_leaves_a_shared_mirror_record(
        self, tmp_path: Path, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        mirror = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        mirror.create(_project())

        with pytest.raises(ProjectNotFoundError):
            project_warehouse.delete("acme")

        assert mirror.exists("acme")

    def test_delete_with_networks_raises(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        warehouse.add(_network(), "v1")
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")


class TestAProjectDeletedWithItsNetworks:
    @pytest.fixture()
    def held(
        self,
        tmp_path: Path,
        project_warehouse: GitJsonProjectWarehouse,
        warehouse: GitJsonNetworkWarehouse,
    ) -> list[tuple[str, str]]:
        """Every ref before the delete, with another project's network beside acme's two."""
        project_warehouse.create(_project())
        project_warehouse.create(_project("other"))
        warehouse.add(_network(), "v1")
        warehouse.update(KEY, _solved(), "v2")
        warehouse.add(_network(name="peak"), "v1")
        warehouse.add(_network("other"), "v1")
        return _git.list_refs(tmp_path, f"{_git.REF_ROOT}/")

    def test_every_ref_goes_in_one_transaction(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        project_warehouse: GitJsonProjectWarehouse,
        held: list[tuple[str, str]],
    ) -> None:
        # Arrange
        transactions: list[list[str]] = []
        real_delete_refs = _git.delete_refs

        def recording(root: Path, refs: list[str]) -> None:
            transactions.append(refs)
            real_delete_refs(root, refs)

        monkeypatch.setattr(_git, "delete_refs", recording)

        # Act
        project_warehouse.delete("acme", cascade=True)

        # Assert
        left = {ref for ref, _ in _git.list_refs(tmp_path, f"{_git.REF_ROOT}/")}
        assert len(transactions) == 1
        assert sorted(transactions[0]) == sorted(ref for ref, _ in held if ref not in left)
        acme = _build_segments(KEY)[0]
        assert [ref for ref in left if f"/{acme}/" in ref] == []

    @pytest.mark.usefixtures("held")
    def test_the_mirror_holds_none_of_them(
        self, tmp_path: Path, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        # Act
        project_warehouse.delete("acme", cascade=True)

        # Assert
        assert not build_project_record_path(tmp_path, "acme").exists()
        for name in ("baseline", "peak"):
            assert not build_network_record_path(tmp_path, "acme", name).exists()
        assert build_network_record_path(tmp_path, "other", "baseline").exists()

    @pytest.mark.usefixtures("held")
    def test_a_network_only_the_mirror_holds_goes_too(
        self, tmp_path: Path, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        # Arrange
        JsonNetworkWarehouse(tmp_path).add(_network(name="stray"), "v1")

        # Act
        project_warehouse.delete("acme", cascade=True)

        # Assert
        assert not build_network_record_path(tmp_path, "acme", "stray").exists()

    @pytest.mark.usefixtures("held")
    def test_a_later_construction_brings_none_of_them_back(
        self, tmp_path: Path, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        # Arrange
        project_warehouse.delete("acme", cascade=True)

        # Act
        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)

        # Assert
        assert [record.project.name for record in projects.list()] == ["", "other"]
        assert networks.list() == [NetworkKey(project="other", name="baseline")]


class TestProjectExists:
    def test_unassigned_project_always_exists(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        assert project_warehouse.exists("")

    def test_exists_reflects_creation(self, project_warehouse: GitJsonProjectWarehouse) -> None:
        assert not project_warehouse.exists("acme")
        project_warehouse.create(_project())
        assert project_warehouse.exists("acme")

    def test_false_for_a_path_traversal_name(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        assert not project_warehouse.exists("../../etc/passwd")


class TestAdd:
    def test_add_creates_the_first_version(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = warehouse.add(_network(), "v1")
        assert info.version_number == 1
        assert warehouse.exists(_network().network_key)

    def test_add_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            warehouse.add(_network(project="ghost"), "v1")


class TestProjectListNetworkRecords:
    def test_list_network_records_for_a_project(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        warehouse.add(_network(), "v1")
        assert [record.key for record in project_warehouse.list_network_records("acme")] == [
            _network().network_key
        ]

    def test_list_network_records_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.list_network_records("ghost")


class TestProjectListing:
    def test_list_returns_created_projects_sorted_by_name(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="zeta"))
        project_warehouse.create(_project(name="alpha"))
        assert [record.project.name for record in project_warehouse.list()] == ["", "alpha", "zeta"]

    def test_list_skips_non_current_refs_under_the_projects_prefix(
        self, tmp_path: Path, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        # Projects have no version-history ref namespace today (unlike
        # networks' versions/<id> refs), but list() defensively skips any
        # non-"/current" ref under refs/tz-ps-warehouse/projects/ rather
        # than assuming every matching ref is a project's current pointer.
        project_warehouse.create(_project(name="acme"))
        tree_sha = _git.write_tree(tmp_path, {"stray.json": _git.write_object(tmp_path, b"{}")})
        commit_sha = _git.commit_tree(tmp_path, tree_sha, None, "stray", "", 1)
        stray_ref = f"{GitJsonProjectWarehouse.build_projects_ref()}stray/not-current"
        _git.update_refs(tmp_path, [_git.RefUpdate(stray_ref, commit_sha)])

        assert [record.project.name for record in project_warehouse.list()] == ["", "acme"]


class TestAddAuthoredVersionLeavesTheTipAlone:
    """The case the whole design exists for: a person edits the network while a
    solve runs, and the solve's results must not become the latest version."""

    def _network_with_a_project(self, root: Path) -> GitJsonNetworkWarehouse:
        warehouse = GitJsonNetworkWarehouse(root)
        projects = GitJsonProjectWarehouse(root, warehouse)
        projects.create(ProjectModel(name="acme"))
        warehouse.add(_network(), "create network")
        return warehouse

    def _authored(
        self,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        parent: VersionId,
    ) -> VersionInfo:
        return warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="R1", attempt_id="J1"), build_solved_handover().handover),
            "results of R1",
            parent_version_id=parent,
        )

    def test_the_edit_made_during_the_solve_stays_the_latest_version(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._network_with_a_project(tmp_path)
        solved_input = warehouse.get_version(_network().network_key).version

        edit = warehouse.update(KEY, _network(), "add wind")
        results = self._authored(warehouse, build_solved_handover, solved_input.version_id)

        current = warehouse.get_record(_network().network_key).version
        assert current.version_id == edit.version_id
        assert current.version_id != results.version_id

    def test_the_authored_version_hangs_off_the_version_the_run_read(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._network_with_a_project(tmp_path)
        solved_input = warehouse.get_version(_network().network_key).version
        warehouse.update(KEY, _network(), "add wind")

        results = self._authored(warehouse, build_solved_handover, solved_input.version_id)

        assert results.parent_version_id == solved_input.version_id

    def test_the_history_holds_the_edit_and_the_results(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._network_with_a_project(tmp_path)
        solved_input = warehouse.get_version(_network().network_key).version
        edit = warehouse.update(KEY, _network(), "add wind")
        results = self._authored(warehouse, build_solved_handover, solved_input.version_id)

        history = {info.version_id for info in warehouse.list_versions(_network().network_key)}
        assert {edit.version_id, results.version_id} <= history


class TestTheAttemptRefGoesWithTheVersion:
    """An attempt ref is what answers a replayed publish. Left behind, it would answer
    with a version id no read can resolve."""

    def _authored(
        self,
        root: Path,
        build_solved_handover: Callable[..., Any],
        run: str = "R1",
    ) -> GitJsonNetworkWarehouse:
        warehouse = GitJsonNetworkWarehouse(root)
        projects = GitJsonProjectWarehouse(root, warehouse)
        projects.create(ProjectModel(name="acme"))
        first = warehouse.add(_network(), "create network")
        warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id=run, attempt_id="J1"), build_solved_handover().handover),
            "results",
            parent_version_id=first.version_id,
        )
        return warehouse

    def _attempt_refs(self, root: Path) -> list[tuple[str, str]]:
        return _git.list_refs(root, GitJsonNetworkWarehouse.build_attempt_refs_prefix())

    def test_a_publish_writes_one(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        self._authored(tmp_path, build_solved_handover)

        assert len(self._attempt_refs(tmp_path)) == 1

    def test_deleting_the_network_takes_it(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._authored(tmp_path, build_solved_handover)

        warehouse.delete(_network().network_key)

        assert self._attempt_refs(tmp_path) == []

    def test_deleting_the_project_with_its_networks_takes_it(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._authored(tmp_path, build_solved_handover)

        GitJsonProjectWarehouse(tmp_path, warehouse).delete("acme", cascade=True)

        assert self._attempt_refs(tmp_path) == []

    def test_deleting_the_version_takes_it(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        warehouse = self._authored(tmp_path, build_solved_handover)
        key = _network().network_key
        # The publish took the current version, and the current one cannot be deleted.
        # The edit branches off the input, so the run's version keeps no derived version.
        created = warehouse.list_versions(key)[0]
        warehouse.update(
            KEY, _network(), "an edit after the solve", parent_version_id=created.version_id
        )
        results = next(
            info for info in warehouse.list_versions(key) if info.authoring_run_id == "R1"
        )

        warehouse.delete_version(key, results.version_id)

        assert self._attempt_refs(tmp_path) == []


class TestAVersionIsStoredDeterministically:
    """Git compresses a version history only when equal content gives equal bytes, so
    the same network assembled in two different orders has to store identically.

    `NetworkModel` is what holds that order. This test is what fails if it stops.
    """

    @staticmethod
    def _stored_record(root: Path, network: NetworkModel) -> bytes:
        warehouse = GitJsonNetworkWarehouse(root)
        GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=network.project_name))
        warehouse.add(network, title="first")

        project_segment, name_segment = _build_segments(network.network_key)
        ref = GitJsonNetworkWarehouse.build_network_current_ref(project_segment, name_segment)
        commit = _git.find_ref_sha(root, ref)
        assert commit is not None
        return _git.read_blob_at_path(root, commit, f"{name_segment}.json")

    @staticmethod
    def _assembled(*components: ComponentModel) -> NetworkModel:
        network = _network()
        network.set_components(list(components))
        return network

    def test_component_order_does_not_change_the_stored_bytes(self, tmp_path: Path) -> None:
        bus, generator = _component("bus_1"), _component("gas", "Generator")

        first = self._stored_record(tmp_path / "first", self._assembled(bus, generator))
        second = self._stored_record(tmp_path / "second", self._assembled(generator, bus))

        assert first == second

    def test_metadata_order_does_not_change_the_stored_bytes(self, tmp_path: Path) -> None:
        first = self._stored_record(
            tmp_path / "first", self._assembled(_component("bus_1", v_nom=110.0, x=1.0))
        )
        second = self._stored_record(
            tmp_path / "second", self._assembled(_component("bus_1", x=1.0, v_nom=110.0))
        )

        assert first == second


def _run_git(root: Path, *args: str, environment: dict[str, str] | None = None) -> str:
    return subprocess.run(
        ["git", *args],
        cwd=root,
        env=None if environment is None else {**os.environ, **environment},
        capture_output=True,
        check=True,
    ).stdout.decode()


def _write_tree_entry_by_entry(root: Path, entries: Mapping[str, str]) -> str:
    with tempfile.TemporaryDirectory() as scratch:
        environment = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        for name, blob_sha in sorted(entries.items()):
            _run_git(
                root,
                "update-index",
                "--add",
                "--cacheinfo",
                f"100644,{blob_sha},{name}",
                environment=environment,
            )
        return _run_git(root, "write-tree", environment=environment).strip()


def _write_objects_one_by_one(root: Path, paths: Sequence[Path]) -> list[str]:
    return [_run_git(root, "hash-object", "-w", "--", str(path)).strip() for path in paths]


class TestATreeWrittenInOneBatchMatchesOneWrittenEntryByEntry:
    """A different tree for the same content would read as a new version's change and
    store every partition again."""

    @staticmethod
    def _network_with_partitions() -> NetworkModel:
        network = _network()
        network.timesteps = ("t1", "t2", "t3")
        for component_type in ("Generator", "Load", "StorageUnit"):
            component = _component("c", component_type)
            network.add_or_replace(component)
            for offset, attribute in enumerate(("p", "q", "p_set")):
                component.set_parameter(
                    Parameter(attribute=attribute, values=(1.0, 2.0, float(offset))),
                    check_capability=False,
                )
        return network

    @staticmethod
    def _stored_tree(root: Path, network: NetworkModel) -> str:
        warehouse = GitJsonNetworkWarehouse(root, max_inline_length=2)
        GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=network.project_name))
        written = warehouse.add(network, title="first")
        return _run_git(root, "rev-parse", f"{written.version_id}^{{tree}}").strip()

    def test_the_same_network_stores_the_same_tree(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        network = self._network_with_partitions()
        with monkeypatch.context() as entry_by_entry:
            entry_by_entry.setattr(_git, "write_tree", _write_tree_entry_by_entry)
            entry_by_entry.setattr(_git, "write_objects_from_files", _write_objects_one_by_one)
            expected = self._stored_tree(tmp_path / "entry-by-entry", network)

        # Act
        batched = self._stored_tree(tmp_path / "batched", network)

        # Assert
        assert batched == expected
        held = _run_git(tmp_path / "batched", "ls-tree", "-r", "--name-only", batched)
        assert len(held.splitlines()) == 1 + 9


def test_a_project_record_takes_both_stamps_from_its_commits(tmp_path: Path) -> None:
    # Arrange
    warehouse = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))
    created = warehouse.create(_project())
    time.sleep(1.1)  # git dates a commit to the whole second

    # Act
    warehouse.update(_project(description="2035 pathways"))

    # Assert
    found = warehouse.get("acme")
    assert found.created_at == created.created_at
    assert found.updated_at > created.updated_at
