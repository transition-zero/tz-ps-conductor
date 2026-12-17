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
from typing import Any, cast

import pytest
from tz_ps_datawarehouse import (
    ComponentsChange,
    CorruptRecordError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    PutComponent,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound import _components_change
from tz_ps_datawarehouse.adapters.outbound._run_values import write_merged_run_values
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    git_json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import GitWriter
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
    ComponentKey,
    ComponentModel,
    DimensionLabel,
    MeasureFailure,
    NetworkDimension,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
    document_without_results,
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

        records = warehouse.read_records_in_project("acme")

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

    def test_a_record_listing_leaves_out_a_record_with_no_readable_identity(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path, drop="framework_name")

        assert warehouse.read_records_in_project("acme") == []

    def test_a_null_framework_name_is_corrupt_to_a_read_and_left_out_of_a_record_listing(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        warehouse._create_the_first_version(_network(), title="first")
        self._plant_a_legacy_record(warehouse, tmp_path, null="framework_name")
        key = NetworkKey(project="acme", name="baseline")

        with pytest.raises(CorruptRecordError):
            warehouse.list("acme")
        assert warehouse.read_records_in_project("acme") == []
        with pytest.raises(CorruptRecordError):
            warehouse.get_record(key)

    def test_a_series_held_apart_twice_is_reported_as_corrupt(
        self, warehouse: GitJsonNetworkWarehouse, tmp_path: Path
    ) -> None:
        """A series held in parquet is attached after the model is built, and a refusal
        there must read as corrupt as one the model's own validator makes."""
        # Arrange
        warehouse._create_the_first_version(_network_with_a_long_series(), title="first")
        _plant_a_second_entry_of_each_series_held_apart(tmp_path)

        # Act / Assert
        with pytest.raises(CorruptRecordError, match="acme/baseline"):
            warehouse.get_version(NetworkKey(project="acme", name="baseline"))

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
        monkeypatch.setattr("shutil.which", lambda _name: None)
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


class TestRefWritesAreAtomic:
    def test_a_rejected_ref_write_leaves_no_half_created_network(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # A version ref without its current ref would read as an absent
        # network whose data is still on disk, so the pair goes in together.
        def rejected(root: Path, updates: list[_git.RefUpdate], **_: object) -> None:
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
    def test_delete_unknown_network_leaves_a_shared_mirror_record(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        mirror = JsonNetworkWarehouse(tmp_path)
        mirror._create_the_first_version(_network(), title="outside git")

        with pytest.raises(NetworkNotFoundError):
            warehouse.delete(_network().network_key)

        assert mirror.exists(_network().network_key)


class TestExists:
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
        if args[1:2] in (["rev-parse"], ["for-each-ref"]):
            read.append(args[1])
        return real(args, *rest, **kwargs)

    monkeypatch.setattr(subprocess, "run", _counting)
    return read


class TestASaveReadsItsRefsOncePerStep:
    """Once to prepare the save and once under the network lock, however many refs each
    step checks."""

    @pytest.fixture()
    def warehouse(self, tmp_path: Path) -> GitJsonNetworkWarehouse:
        # What this counts is a git process for each read, which only the reader's off
        # switch still starts.
        return GitJsonNetworkWarehouse(tmp_path, long_lived_reader=False)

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
        if args[1:2] == ["config"]:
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
    """Each ref name or prefix a read asks for, whether the reader answers it or a
    ``for-each-ref`` does."""
    patterns: list[str] = []

    def _recording(real: Callable[..., Any]) -> Callable[..., Any]:
        def recorded(root: Path, *requested: str, **named: Any) -> Any:
            patterns.extend(requested)
            return real(root, *requested, **named)

        return recorded

    monkeypatch.setattr(_git, "read_refs", _recording(_git.read_refs))
    monkeypatch.setattr(_git, "list_refs", _recording(_git.list_refs))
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


def _count_the_parses(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Each document a read parses, in order. The parse is reached through the module, so a
    warehouse built before this patch reads the counted one."""
    parsed: list[str] = []
    held = _git._parse_document_blob

    def counted(root: Path, commit_sha: str, entry_name: str, *rest: Any) -> _git.ParsedDocument:
        parsed.append(entry_name)
        return held(root, commit_sha, entry_name, *rest)

    monkeypatch.setattr(_git, "_parse_document_blob", counted)
    return parsed


class TestRecords:
    def test_get_record_reports_the_first_version_as_the_creation_time(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "v2")
        assert warehouse.get_record(_network().network_key).created_at == v1.created_at

    def test_a_later_version_keeps_a_creation_time_from_long_ago(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Every commit of a one-second test carries the same date, so a record that took
        its own commit's date passes the tests above. This dates the first version long
        ago, where only the root commit answers it."""
        # Arrange
        monkeypatch.setenv("GIT_AUTHOR_DATE", "1600000000 +0000")
        first = warehouse._create_the_first_version(_network(), title="v1")
        monkeypatch.delenv("GIT_AUTHOR_DATE")

        # Act
        warehouse.update(KEY, _network(), "v2")

        # Assert
        assert warehouse.get_record(_network().network_key).created_at == first.created_at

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

        def counted(name: str) -> Callable[..., Any]:
            original = getattr(_git, name)

            def read(root: Path, sha: str, **named: Any) -> Any:
                reads.append(name)
                return original(root, sha, **named)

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

    def test_get_document_reads_and_decodes_the_document_once(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A commit names one content, so a second read of the same version parses none."""
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        parsed = _count_the_parses(monkeypatch)

        # Act
        warehouse.get_document(KEY)
        warehouse.get_document(KEY)

        # Assert
        assert len(parsed) == 1

    def test_the_budget_its_caller_gives_is_what_the_cache_holds_to(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The budget counts the JSON a held document was parsed from. A warehouse given one
        too small to hold a document parses it on every read, so one large network cannot
        push every smaller one out."""
        # Arrange
        warehouse = git_json_network_warehouse.GitJsonNetworkWarehouse(
            tmp_path, parsed_document_bytes=1
        )
        warehouse._create_the_first_version(_network(), title="v1")
        parsed = _count_the_parses(monkeypatch)

        # Act
        warehouse.get_document(KEY)
        warehouse.get_document(KEY)

        # Assert
        assert len(parsed) == 2

    def test_a_caller_that_changes_a_document_does_not_change_the_next_read(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        """Every reader shares one parse, so each is answered with a document of its own."""
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        first = warehouse.get_document(KEY)

        # Act: the type forbids this, and the cache holds whatever a caller does anyway.
        cast(dict[str, Any], first.document)["status"] = "a caller wrote this"

        # Assert
        assert warehouse.get_document(KEY).document["status"] != "a caller wrote this"

    def test_a_caller_cannot_change_a_component_of_a_document_it_read(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        """A top level of its own is not enough: the bodies under it are the shared parse."""
        # Arrange
        network = _network()
        network.add_or_replace(_component("north"))
        warehouse._create_the_first_version(network, title="v1")
        held = warehouse.get_document(KEY).document["components"][0]
        # A copy, so the assertion reads what the version held before the change.
        stored = dict(held)

        # Act
        with pytest.raises(TypeError):
            cast(dict[str, Any], held)["p_nom"] = 4321.0

        # Assert
        assert warehouse.get_document(KEY).document["components"][0] == stored

    def test_a_caller_that_rewrites_the_components_it_read_leaves_the_next_read(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        """Every list of a document is the caller's own, so one that appends to or sorts any
        of them reaches no other reader of that commit."""
        # Arrange
        network = _network().model_copy(update={"timesteps": ("t0", "t1")})
        network.add_or_replace(_component("north"))
        warehouse._create_the_first_version(network, title="v1")
        read = warehouse.get_document(KEY).document
        components, timesteps = read["components"], read["timesteps"]
        stored = (list(components), list(timesteps))

        # Act
        components.append({"component_type": "Bus", "name": "ghost"})
        components.sort(key=lambda body: str(body["name"]))
        timesteps.append("t999")

        # Assert
        again = warehouse.get_document(KEY).document
        assert (again["components"], again["timesteps"]) == stored
        assert (
            warehouse.list_held_component_keys(
                KEY, [ComponentKey(component_type="Bus", name="ghost")]
            )
            == []
        )

    def test_a_caller_cannot_merge_into_a_document_it_read(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        """``dict.__ior__`` is its own slot, so refusing ``update`` does not refuse ``|=``."""
        # Arrange
        network = _network()
        network.add_or_replace(_component("north"))
        warehouse._create_the_first_version(network, title="v1")
        held = cast(dict[str, Any], warehouse.get_document(KEY).document["components"][0])
        stored = dict(held)

        # Act / Assert
        with pytest.raises(TypeError):
            held.__ior__({"p_nom": 1.0})
        assert warehouse.get_document(KEY).document["components"][0] == stored

    def test_list_summaries_covers_the_same_networks_as_list(
        self, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        warehouse._create_the_first_version(_network(project="acme", name="a"), title="v1")
        warehouse._create_the_first_version(_network(project="other", name="c"), title="v1")
        assert [
            summary.key for summary in warehouse.list_summaries(limit=10).items
        ] == warehouse.list()
        assert [
            record.key for record in warehouse.read_records_in_project("acme")
        ] == warehouse.list("acme")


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


class TestProjectUpdate:
    def test_update_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.update(_project())


class TestProjectDelete:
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


class TestAFiguresRefAndItsVersion:
    """A figures ref keys itself by the commit, so a delete that leaves one behind leaves a
    ref naming a version no read can reach."""

    @pytest.fixture()
    def stored(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> VersionId:
        project_warehouse.create(_project())
        warehouse.add(_network(), "v1")
        version = warehouse.get_record(KEY).version.version_id
        warehouse.write_figures(KEY, {"figure:capacity": "{}"}, version_id=version)
        return version

    def _list_figures_refs(self, root: Path) -> list[str]:
        return [ref for ref, _ in _git.list_refs(root, _git.FIGURES_REFS_PREFIX)]

    def test_deleting_the_network_takes_its_figures_ref(
        self, tmp_path: Path, warehouse: GitJsonNetworkWarehouse, stored: VersionId
    ) -> None:
        # Arrange
        assert self._list_figures_refs(tmp_path) != []

        # Act
        warehouse.delete(KEY)

        # Assert
        assert self._list_figures_refs(tmp_path) == []

    def test_renaming_the_network_keeps_the_figure_on_its_new_version(
        self, warehouse: GitJsonNetworkWarehouse, stored: VersionId
    ) -> None:
        """A rename writes a new commit from the stored document, and a filled figure lives
        in a ref keyed by the old one."""
        # Act
        warehouse.rename(KEY, "renamed")

        # Assert
        renamed = NetworkKey(project=KEY.project, name="renamed")
        assert warehouse.get_record(renamed).metadata.get("figure:capacity") == "{}"

    def test_renaming_the_project_keeps_the_figure_on_its_new_version(
        self,
        project_warehouse: GitJsonProjectWarehouse,
        warehouse: GitJsonNetworkWarehouse,
        stored: VersionId,
    ) -> None:
        # Act
        project_warehouse.rename("acme", "renamed")

        # Assert
        moved = NetworkKey(project="renamed", name=KEY.name)
        assert warehouse.get_record(moved).metadata.get("figure:capacity") == "{}"

    def test_deleting_the_project_takes_its_figures_ref(
        self,
        tmp_path: Path,
        project_warehouse: GitJsonProjectWarehouse,
        stored: VersionId,
    ) -> None:
        # Arrange
        assert self._list_figures_refs(tmp_path) != []

        # Act
        project_warehouse.delete("acme", cascade=True)

        # Assert
        assert self._list_figures_refs(tmp_path) == []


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

        def recording(root: Path, refs: list[str], *, writer: GitWriter | None = None) -> None:
            transactions.append(refs)
            real_delete_refs(root, refs, writer=writer)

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
        assert [record.project.name for record in projects.list()] == ["other"]
        assert networks.list() == [NetworkKey(project="other", name="baseline")]


class TestProjectExists:
    def test_the_unassigned_project_does_not_exist_until_it_is_created(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        # Arrange
        assert not project_warehouse.exists("")

        # Act
        project_warehouse.create(ProjectModel(name=""))

        # Assert
        assert project_warehouse.exists("")

    def test_false_for_a_path_traversal_name(
        self, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        assert not project_warehouse.exists("../../etc/passwd")


class TestAdd:
    def test_add_unknown_project_raises(
        self, project_warehouse: GitJsonProjectWarehouse, warehouse: GitJsonNetworkWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            warehouse.add(_network(project="ghost"), "v1")


class TestProjectListNetworkRecords:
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
        assert [record.project.name for record in project_warehouse.list()] == ["alpha", "zeta"]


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


def _write_tree_entry_by_entry(root: Path, entries: Mapping[str, str], **_: object) -> str:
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


def _write_objects_one_by_one(
    root: Path, paths: Sequence[Path], process_count: int | None = None
) -> list[str]:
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
    def _list_tree_entries(root: Path, network: NetworkModel) -> list[str]:
        """Each entry of the version's tree as "<sha> <name>", less the stored aggregates.

        That file holds a float DuckDB works out from parallel partial aggregates, and
        adding floats in another order answers another number in the last bits, so two
        writes of one network give two blobs for it. Every other entry is byte for byte
        what the write put there, which is what this suite is about.
        """
        warehouse = GitJsonNetworkWarehouse(root, max_inline_length=2)
        GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=network.project_name))
        written = warehouse.add(network, title="first")
        listed = _run_git(root, "ls-tree", "-r", f"{written.version_id}^{{tree}}").splitlines()
        entries = [f"{line.split()[2]} {line.split()[3]}" for line in listed if line]
        return sorted(entry for entry in entries if not entry.endswith(_git.AGGREGATES_FILE))

    def test_the_same_network_stores_the_same_tree(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        network = self._network_with_partitions()
        with monkeypatch.context() as entry_by_entry:
            entry_by_entry.setattr(_git, "write_tree", _write_tree_entry_by_entry)
            entry_by_entry.setattr(_git, "write_objects_from_files", _write_objects_one_by_one)
            expected = self._list_tree_entries(tmp_path / "entry-by-entry", network)

        # Act
        batched = self._list_tree_entries(tmp_path / "batched", network)

        # Assert
        assert batched == expected
        assert len(batched) == 1 + 9  # the document and the partitions


_LONG = 600
"""Past the 512 values a stored version keeps in its document."""


def _network_with_a_long_series() -> NetworkModel:
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(_LONG))
    load = ComponentModel(component_type="Load", name="city")
    load.set_parameter(
        Parameter(attribute="p_set", values=tuple(float(step) for step in range(_LONG))),
        check_capability=False,
    )
    network.add_or_replace(load)
    return network


def _plant_a_second_entry_of_each_series_held_apart(root: Path) -> None:
    """The partitions stay, carried by their blobs, so only the document is wrong."""
    from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
        git_json_network_warehouse,
    )

    key = NetworkKey(project="acme", name="baseline")
    project_segment, name_segment = git_json_network_warehouse._build_segments(key)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(project_segment, name_segment)
    parent = _git.find_ref_sha(root, ref)
    assert parent is not None
    stored = json.loads(_git.read_blob_at_path(root, parent, f"{name_segment}.json"))
    held_apart = [entry for entry in stored["parameters"] if entry.get("form") == "parquet"]
    assert held_apart
    stored["parameters"] = [*stored["parameters"], *held_apart]
    tree = _git.write_network_tree_over_partitions(root, name_segment, stored, parent)
    commit = _git.commit_tree(root, tree, parent, "planted", "", 2)
    _git.update_refs(root, [_git.RefUpdate(ref, commit, parent)])


class TestRunValuesAddedToAVersionGoWithIt:
    """Run values added after a version's commit sit under a ref of their own, which
    nothing reaches once the version is gone."""

    @staticmethod
    def _add_run_values(
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        version_id: VersionId,
        measure: str = "revenue",
    ) -> None:
        added = build_solved_handover(
            run_values=[("measure", measure, "Generator", "gas", None, None, 70.0)],
            computed_measures=(measure,),
            prefix=f"measures/{measure}",
        ).handover.run_values
        warehouse.update_run_values(KEY, added, version_id=version_id)

    @staticmethod
    def _list_run_values_refs(root: Path) -> list[str]:
        return [
            ref
            for ref, _ in _git.list_refs(
                root, _git.RUN_VALUES_REFS_PREFIX, _git.RUN_VALUES_BY_LABEL_REFS_PREFIX
            )
        ]

    @pytest.fixture(params=[False, True], ids=["no dimension", "a dimension"])
    def holds_a_dimension(self, request: pytest.FixtureRequest) -> bool:
        return bool(request.param)

    @staticmethod
    def _build_network(holds_a_dimension: bool) -> NetworkModel:
        network = _network()
        if holds_a_dimension:
            network.set_dimensions(
                [
                    NetworkDimension(
                        name="scenario",
                        labels=(
                            DimensionLabel(key="low", name="Low"),
                            DimensionLabel(key="high", name="High"),
                        ),
                    )
                ]
            )
        return network

    def test_a_network_with_no_dimension_keeps_them_under_the_ref_it_had(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(False), "v1")

        # Act
        self._add_run_values(warehouse, build_solved_handover, first.version_id)

        # Assert
        assert self._list_run_values_refs(tmp_path) == [
            f"refs/tz-ps-warehouse/run-values/{first.version_id}"
        ]

    def test_a_network_that_holds_a_dimension_keeps_them_under_a_ref_of_its_own(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(True), "v1")

        # Act
        self._add_run_values(warehouse, build_solved_handover, first.version_id)

        # Assert
        assert self._list_run_values_refs(tmp_path) == [
            f"refs/tz-ps-warehouse/run-values-by-label/{first.version_id}"
        ]
        assert [name.name for name in warehouse.list_run_value_names(KEY)] == ["revenue"]

    def test_a_ref_of_the_other_name_is_not_read_for_a_network_that_holds_a_dimension(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(True), "v1")
        planted = tmp_path / "planted.parquet"
        planted.write_bytes(b"rows that name no label")
        _git.write_run_values_ref(
            tmp_path,
            str(first.version_id),
            planted,
            expected=_git.UNBORN,
            holds_a_dimension=False,
        )
        planted.unlink()

        # Act
        found = _git.find_run_values_sha(tmp_path, str(first.version_id))

        # Assert
        assert found is None
        assert warehouse.list_run_value_names(KEY) == []

    def test_a_ref_of_the_other_name_does_not_hide_the_file_of_a_network_that_holds_a_dimension(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(True), "v1")
        self._add_run_values(warehouse, build_solved_handover, first.version_id)
        held = _git.find_run_values_blob(tmp_path, str(first.version_id))
        assert held is not None
        planted = tmp_path / "planted.parquet"
        planted.write_bytes(b"rows that name no label")
        _git.write_run_values_ref(
            tmp_path,
            str(first.version_id),
            planted,
            expected=_git.UNBORN,
            holds_a_dimension=False,
        )
        planted.unlink()

        # Act
        found = _git.find_run_values_blob(tmp_path, str(first.version_id))

        # Assert
        assert found == held
        assert found[0] == _git.RUN_VALUES_BY_LABEL_FILE
        assert [name.name for name in warehouse.list_run_value_names(KEY)] == ["revenue"]

    def _write_a_solved_version_under_the_older_file(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> VersionInfo:
        """A version that holds a dimension, as a build that named every run values file
        alike wrote it: its commit holds ``run_values.parquet``, with the measure "opex"."""
        first = warehouse.add(self._build_network(True), "v1")
        solved = build_solved_handover(
            run_values=[("measure", "opex", "Generator", "gas", None, None, 30.0)],
            computed_measures=("opex",),
        ).handover
        with monkeypatch.context() as older:
            older.setattr(_git, "build_run_values_file_name", lambda document: "run_values.parquet")
            written = warehouse.update(
                KEY,
                SolveResult(RunAttempt(run_id="R1", attempt_id="J1"), solved),
                "results",
                parent_version_id=first.version_id,
            )
        assert warehouse.get_record(KEY, version_id=written.version_id).dimensions
        assert "run_values.parquet" in [
            entry.name for entry in _git.list_tree_entries(tmp_path, str(written.version_id))
        ]
        return written

    def test_the_older_file_of_a_network_that_holds_a_dimension_is_not_read_as_its_measures(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())

        # Act
        written = self._write_a_solved_version_under_the_older_file(
            tmp_path, warehouse, build_solved_handover, monkeypatch
        )

        # Assert
        assert _git.find_run_values_blob(tmp_path, str(written.version_id)) is None
        assert warehouse.list_run_value_names(KEY) == []

    def test_measures_added_beside_the_older_file_are_read_and_kept_by_a_later_write(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        written = self._write_a_solved_version_under_the_older_file(
            tmp_path, warehouse, build_solved_handover, monkeypatch
        )

        # Act
        self._add_run_values(warehouse, build_solved_handover, written.version_id)
        first = [name.name for name in warehouse.list_run_value_names(KEY)]
        self._add_run_values(warehouse, build_solved_handover, written.version_id, "supply")

        # Assert
        assert first == ["revenue"]
        assert [name.name for name in warehouse.list_run_value_names(KEY)] == [
            "revenue",
            "supply",
        ]
        held = _git.find_run_values_blob(tmp_path, str(written.version_id))
        assert held is not None
        assert held[0] == _git.RUN_VALUES_BY_LABEL_FILE

    def test_a_ref_of_the_name_it_had_is_still_read_for_a_network_with_no_dimension(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(False), "v1")

        # Act
        self._add_run_values(warehouse, build_solved_handover, first.version_id)

        # Assert
        assert _git.find_run_values_sha(tmp_path, str(first.version_id)) is not None
        assert [name.name for name in warehouse.list_run_value_names(KEY)] == ["revenue"]

    def test_the_document_of_a_version_is_read_once_to_tell_which_names_it_holds(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(False), "v1")
        self._add_run_values(warehouse, build_solved_handover, first.version_id)
        monkeypatch.setattr(_git, "_RUN_VALUES_FILE_NAMES", {})
        read: list[str] = []
        real = _git.read_blob

        def _counting(root: Path, sha: str, **kwargs: Any) -> bytes:
            read.append(sha)
            return real(root, sha, **kwargs)

        monkeypatch.setattr(_git, "read_blob", _counting)

        # Act
        found = [_git.find_run_values_blob(tmp_path, str(first.version_id)) for _ in range(3)]

        # Assert
        assert found[0] is not None
        assert found == [found[0]] * 3
        assert len(read) == 1

    def test_deleting_the_network_deletes_them(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        holds_a_dimension: bool,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(holds_a_dimension), "v1")
        self._add_run_values(warehouse, build_solved_handover, first.version_id)

        # Act
        warehouse.delete(KEY)

        # Assert
        assert self._list_run_values_refs(tmp_path) == []

    def test_deleting_a_version_deletes_its_own_and_keeps_another_s(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        holds_a_dimension: bool,
    ) -> None:
        # Arrange
        network = self._build_network(holds_a_dimension)
        project_warehouse.create(_project())
        first = warehouse.add(network, "v1")
        second = warehouse.update(KEY, network, "v2", parent_version_id=first.version_id)
        third = warehouse.update(KEY, network, "v3", parent_version_id=first.version_id)
        self._add_run_values(warehouse, build_solved_handover, second.version_id)
        self._add_run_values(warehouse, build_solved_handover, third.version_id)
        kept = self._list_run_values_refs(tmp_path)
        kept.remove(
            _git.build_run_values_ref(str(second.version_id), holds_a_dimension=holds_a_dimension)
        )

        # Act
        warehouse.delete_version(KEY, second.version_id)

        # Assert
        assert self._list_run_values_refs(tmp_path) == kept

    def test_deleting_the_project_with_its_networks_deletes_them(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        holds_a_dimension: bool,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(self._build_network(holds_a_dimension), "v1")
        self._add_run_values(warehouse, build_solved_handover, first.version_id)

        # Act
        project_warehouse.delete("acme", cascade=True)

        # Assert
        assert self._list_run_values_refs(tmp_path) == []


class TestAWriteBetweenRunValuesMergeAndItsRef:
    """Run values are merged outside the record lock; each test makes another write
    land between the merge and the ref write."""

    _MERGE = (
        "tz_ps_datawarehouse.adapters.outbound.git_document_store."
        "git_json_network_warehouse.write_merged_run_values"
    )

    @staticmethod
    def _measure(build_solved_handover: Callable[..., Any]) -> Any:
        return build_solved_handover(
            run_values=[("measure", "revenue", "Generator", "gas", None, None, 70.0)],
            computed_measures=("revenue",),
            prefix="measures/run-1",
        ).handover.run_values

    def _merge_then(self, monkeypatch: pytest.MonkeyPatch, between: Callable[[], object]) -> None:
        def merge_then_interleave(*args: Any) -> None:
            write_merged_run_values(*args)
            monkeypatch.setattr(self._MERGE, write_merged_run_values)
            between()

        monkeypatch.setattr(self._MERGE, merge_then_interleave)

    def test_a_failure_recorded_meanwhile_is_kept(
        self,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(_network(), "v1")
        failure = MeasureFailure(measure="cost", reason="boom", retry_key="1")
        self._merge_then(
            monkeypatch,
            lambda: warehouse.record_measure_failures(KEY, [failure], version_id=first.version_id),
        )

        # Act
        with pytest.raises(GitCommandError):
            warehouse.update_run_values(
                KEY, self._measure(build_solved_handover), version_id=first.version_id
            )

        # Assert
        assert warehouse.list_measure_failures(KEY, version_id=first.version_id) == [failure]

    def test_a_version_deleted_meanwhile_gains_no_run_values_ref(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(_network(), "v1")
        doomed = warehouse.update(KEY, _network(), "v2", parent_version_id=first.version_id)
        warehouse.update(KEY, _network(), "v3", parent_version_id=first.version_id)
        self._merge_then(monkeypatch, lambda: warehouse.delete_version(KEY, doomed.version_id))

        # Act
        with pytest.raises(VersionNotFoundError):
            warehouse.update_run_values(
                KEY, self._measure(build_solved_handover), version_id=doomed.version_id
            )

        # Assert
        assert _git.list_refs(tmp_path, _git.RUN_VALUES_REFS_PREFIX) == []

    def test_a_save_that_overtook_the_version_keeps_the_json_mirror(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        project_warehouse: GitJsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        first = warehouse.add(_network(), "v1")
        self._merge_then(
            monkeypatch,
            lambda: warehouse.update(KEY, _network(), "v2", parent_version_id=first.version_id),
        )

        # Act
        warehouse.update_run_values(
            KEY, self._measure(build_solved_handover), version_id=first.version_id
        )

        # Assert
        assert JsonNetworkWarehouse(tmp_path).list_run_value_names(KEY) == []


def test_run_values_added_to_the_current_version_reach_the_json_mirror(
    tmp_path: Path,
    warehouse: GitJsonNetworkWarehouse,
    project_warehouse: GitJsonProjectWarehouse,
    build_solved_handover: Callable[..., Any],
) -> None:
    # Arrange
    project_warehouse.create(_project())
    first = warehouse.add(_network(), "v1")
    added = TestAWriteBetweenRunValuesMergeAndItsRef._measure(build_solved_handover)

    # Act
    warehouse.update_run_values(KEY, added, version_id=first.version_id)

    # Assert
    assert [held.name for held in JsonNetworkWarehouse(tmp_path).list_run_value_names(KEY)] == [
        "revenue"
    ]


class TestGitProcesses:
    def test_a_save_starts_no_more_git_processes_than_it_needs(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """One git process costs about 10 ms whatever it does, so their count is what a save
        of a large network pays. Raise this bound only beside a measurement."""
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        warehouse.update(KEY, _network(), "a save that fills the caches a first one leaves cold")
        counted = _count_git_processes(monkeypatch)

        # Act
        warehouse.update(KEY, _network(), "v3")

        # Assert
        assert len(counted) <= 10, f"a save now starts {len(counted)}: {sorted(counted)}"


class TestTheHashProcessCount:
    def test_the_count_its_caller_gives_is_what_a_save_hashes_with(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        warehouse = git_json_network_warehouse.GitJsonNetworkWarehouse(
            tmp_path, hash_process_count=7
        )
        asked = _record_the_hash_process_count(monkeypatch)

        # Act
        warehouse._create_the_first_version(_network(), title="v1")

        # Assert
        assert asked == [7]

    def test_a_caller_that_gives_none_hashes_with_the_count_the_machine_allows(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        warehouse = git_json_network_warehouse.GitJsonNetworkWarehouse(tmp_path)
        asked = _record_the_hash_process_count(monkeypatch)

        # Act
        warehouse._create_the_first_version(_network(), title="v1")

        # Assert
        assert asked == [_git.calculate_default_hash_process_count()]


def _record_the_hash_process_count(monkeypatch: pytest.MonkeyPatch) -> list[int | None]:
    asked: list[int | None] = []
    real = _git.write_objects_from_files

    def recording(root: Path, paths: Sequence[Path], process_count: int | None = None) -> list[str]:
        asked.append(process_count)
        return real(root, paths, process_count)

    monkeypatch.setattr(_git, "write_objects_from_files", recording)
    return asked


def _count_git_processes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    counted: list[str] = []
    real = _git._run_git

    def counting(args: list[str], **options: Any) -> bytes:
        counted.append(args[0])
        return real(args, **options)

    monkeypatch.setattr(_git, "_run_git", counting)
    return counted


class TestDocumentPasses:
    def test_a_save_of_some_components_makes_no_more_document_passes_than_it_needs(
        self, warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """One pass over the stored document costs 43 ms at 26,041 components, so a save of
        a few components takes the pass its answer needs and no other. Raise this bound only
        beside a measurement."""
        # Arrange
        warehouse._create_the_first_version(_network(), title="v1")
        change = ComponentsChange(put_components=(PutComponent(_component("north")),))
        counted = _count_document_passes(monkeypatch)

        # Act
        warehouse.update(KEY, change, "add one bus")

        # Assert
        assert len(counted) <= 1, f"a save now walks the whole document {len(counted)} times"


def _count_document_passes(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Every pass a save makes, wherever it starts. Each module imported the function by
    name, so a patch of one module's own name leaves the other module's pass uncounted."""
    counted: list[int] = []

    def counting(document: Mapping[str, Any]) -> dict[str, Any]:
        counted.append(len(document.get("components", ())))
        return document_without_results(document)

    for module in (git_json_network_warehouse, _components_change):
        monkeypatch.setattr(f"{module.__name__}.document_without_results", counting)
    return counted
