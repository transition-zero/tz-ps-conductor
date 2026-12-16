"""Tests for _migrate_if_needed(): importing an existing JSON-warehouse directory
into git, rerun on every construction rather than once, so a record added or edited
under NON_VERSIONED between two constructions is still picked up.

Every fixture here seeds the directory through the real JSON adapter. Its
filenames are lossy slugs, so hand-written paths would not exercise the
name a lookup actually uses.
"""

from __future__ import annotations

import errno
import json
import math
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import CorruptRecordError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_project_record_path,
    encode_project_segment,
    encode_segment,
    list_network_record_paths,
    list_project_record_paths,
)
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
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import StoredNetwork
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
)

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
        networks.add(
            NetworkModel(project_name=project, name=name, framework_name="pypsa"),
            f"created {name}",
            description="from the json warehouse",
        )


def _migrated_from_a_naive_timestamp(root: Path) -> GitJsonNetworkWarehouse:
    # The migration stamps the version from the stored created_at, which may carry no
    # offset.
    _seed(root)
    record = build_network_record_path(root, PROJECT, NETWORK)
    payload = json.loads(record.read_text(encoding="utf-8"))
    payload["created_at"] = "2024-01-01T00:00:00"
    record.write_text(json.dumps(payload), encoding="utf-8")
    return GitJsonNetworkWarehouse(root)


@pytest.fixture
def east_of_utc(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    # A naive stamp read as local time and the same stamp read as UTC only differ where
    # the offset does, so this guards nothing on a machine running UTC - as CI does.
    if not hasattr(time, "tzset"):
        pytest.skip("the process timezone cannot be changed on this platform")
    monkeypatch.setenv("TZ", "Asia/Tokyo")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def test_a_migrated_version_dates_its_trailer_and_its_author_line_alike(
    tmp_path: Path, east_of_utc: None
) -> None:
    warehouse = _migrated_from_a_naive_timestamp(tmp_path)

    root_sha = str(warehouse.list_versions(KEY)[0].version_id)
    metadata = _git.read_commit_metadata(tmp_path, root_sha)

    assert metadata.written_at == metadata.created_at


def test_a_migrated_naive_timestamp_leaves_the_history_oldest_first(tmp_path: Path) -> None:
    warehouse = _migrated_from_a_naive_timestamp(tmp_path)
    warehouse.update(
        KEY, NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa"), "v2"
    )

    assert [info.version_number for info in warehouse.list_versions(KEY)] == [1, 2]


def _seed_a_stamped_project(root: Path, *, created_at: str | int, updated_at: str | int) -> None:
    JsonProjectWarehouse(root, JsonNetworkWarehouse(root)).create(ProjectModel(name=PROJECT))
    path = build_project_record_path(root, PROJECT)
    stored = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(
        json.dumps({**stored, "created_at": created_at, "updated_at": updated_at}),
        encoding="utf-8",
    )


class TestMigratesUnderTheOriginalNames:
    def test_the_projects_stamps_come_from_its_envelope_not_its_mtime(self, tmp_path: Path) -> None:
        # Arrange
        _seed_a_stamped_project(
            tmp_path,
            created_at="2024-01-01T00:00:00+00:00",
            updated_at="2024-01-02T00:00:00+00:00",
        )

        # Act
        projects = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        found = projects.get(PROJECT)
        assert found.created_at == datetime(2024, 1, 1, tzinfo=UTC)
        assert found.updated_at == datetime(2024, 1, 2, tzinfo=UTC)

    def test_epoch_second_stamps_are_read_as_the_json_adapter_reads_them(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        _seed_a_stamped_project(tmp_path, created_at=1704067200, updated_at=1704153600)

        # Act
        projects = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        found = projects.get(PROJECT)
        assert found.created_at == datetime(2024, 1, 1, tzinfo=UTC)
        assert found.updated_at == datetime(2024, 1, 2, tzinfo=UTC)

    def test_a_reconciled_projects_updated_at_comes_from_its_envelope(self, tmp_path: Path) -> None:
        # Arrange
        _seed_a_stamped_project(
            tmp_path,
            created_at="2024-01-01T00:00:00+00:00",
            updated_at="2024-01-02T00:00:00+00:00",
        )
        GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))
        JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).update(
            ProjectModel(name=PROJECT, description="edited outside git")
        )
        path = build_project_record_path(tmp_path, PROJECT)
        stored = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(
            json.dumps({**stored, "updated_at": "2024-03-01T00:00:00+00:00"}), encoding="utf-8"
        )

        # Act
        projects = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        found = projects.get(PROJECT)
        assert found.project.description == "edited outside git"
        assert found.created_at == datetime(2024, 1, 1, tzinfo=UTC)
        assert found.updated_at == datetime(2024, 3, 1, tzinfo=UTC)

    def test_an_update_outside_git_that_changes_only_the_stamp_is_imported(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        _seed_a_stamped_project(
            tmp_path,
            created_at="2024-01-01T00:00:00+00:00",
            updated_at="2024-01-02T00:00:00+00:00",
        )
        GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))
        JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).update(
            ProjectModel(name=PROJECT)
        )
        path = build_project_record_path(tmp_path, PROJECT)
        stored = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(
            json.dumps({**stored, "updated_at": "2024-03-01T00:00:00+00:00"}), encoding="utf-8"
        )

        # Act
        projects = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        assert projects.get(PROJECT).updated_at == datetime(2024, 3, 1, tzinfo=UTC)

    def test_a_naive_updated_at_is_read_as_utc(self, tmp_path: Path, east_of_utc: None) -> None:
        # Arrange
        _seed_a_stamped_project(
            tmp_path,
            created_at="2024-01-01T00:00:00+00:00",
            updated_at="2024-01-01T09:00:00",
        )

        # Act
        projects = GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        assert projects.get(PROJECT).updated_at == datetime(2024, 1, 1, 9, tzinfo=UTC)

    def test_the_network_is_found_by_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJsonNetworkWarehouse(tmp_path).exists(KEY)

    def test_the_network_is_listed_under_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJsonNetworkWarehouse(tmp_path).list() == [KEY]

    def test_the_network_is_read_back_under_its_original_key(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        assert GitJsonNetworkWarehouse(tmp_path).get_version(KEY).network.network_key == KEY

    def test_the_project_is_found_by_its_original_name(self, tmp_path: Path) -> None:
        _seed(tmp_path)

        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)

        assert projects.get(PROJECT).project.description == "seeded"
        assert [record.key for record in projects.list_network_records(PROJECT)] == [KEY]

    def test_a_name_that_needs_encoding_survives(self, tmp_path: Path) -> None:
        awkward = "a name\\with:everything*"
        _seed(tmp_path, project=awkward, names=(awkward,))

        warehouse = GitJsonNetworkWarehouse(tmp_path)

        assert warehouse.list() == [NetworkKey(project=awkward, name=awkward)]

    def test_migrated_networks_get_no_title_or_description(self, tmp_path: Path) -> None:
        # The pre-migration JSON file never stored a title/description (there is no
        # version block in it), so the commit the migration produces can only carry
        # the fixed, empty values - not whatever a caller passed to add().
        _seed(tmp_path)

        history = GitJsonNetworkWarehouse(tmp_path).list_versions(KEY)

        assert [(info.title, info.description) for info in history] == [("", "")]

    def test_the_migrated_file_still_holds_a_readable_record(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        GitJsonNetworkWarehouse(tmp_path)

        assert JsonNetworkWarehouse(tmp_path).get_version(KEY).network.network_key == KEY

    def test_migration_does_not_change_the_records_version_id(self, tmp_path: Path) -> None:
        # The pre-migration file is already in JsonNetworkWarehouse's own format -
        # nothing about it needs rewriting - so migrating into git must not rewrite
        # it, which would change the version_id that adapter reads off it.
        _seed(tmp_path)
        before = JsonNetworkWarehouse(tmp_path).list_versions(KEY)[0].version_id

        GitJsonNetworkWarehouse(tmp_path)

        after = JsonNetworkWarehouse(tmp_path).list_versions(KEY)[0].version_id
        assert after == before


class TestResume:
    def test_a_failure_part_way_through_leaves_the_rest_for_a_later_run(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _seed(tmp_path, names=("a", "b", "c"))
        migrate_one = _git._migrate_network_file
        seen: list[Path] = []

        def fails_on_the_second(
            root: Path,
            path: Path,
            published: Mapping[tuple[str, ...], _git.MirrorPublish],
            reads: _git.CachedReads,
        ) -> bool:
            seen.append(path)
            if len(seen) == 2:
                raise RuntimeError("interrupted")
            return migrate_one(root, path, published, reads)

        monkeypatch.setattr(_git, "_migrate_network_file", fails_on_the_second)
        with pytest.raises(RuntimeError):
            GitJsonNetworkWarehouse(tmp_path)
        monkeypatch.undo()

        assert GitJsonNetworkWarehouse(tmp_path).list() == [
            NetworkKey(project=PROJECT, name=name) for name in ("a", "b", "c")
        ]

    def test_a_record_added_after_migration_is_still_picked_up_later(self, tmp_path: Path) -> None:
        # There is no completed-once marker: a root can move back to NON_VERSIONED
        # and gain new records between one construction and the next, and those must
        # still be found - the scan reruns every construction rather than trusting
        # that nothing changed since the last one.
        _seed(tmp_path)
        GitJsonNetworkWarehouse(tmp_path)

        networks = JsonNetworkWarehouse(tmp_path)
        networks.add(
            NetworkModel(project_name=PROJECT, name="late", framework_name="pypsa"), "late"
        )

        assert sorted(GitJsonNetworkWarehouse(tmp_path).list()) == sorted(
            [KEY, NetworkKey(project=PROJECT, name="late")]
        )

    def test_an_already_imported_record_is_not_imported_twice(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        GitJsonNetworkWarehouse(tmp_path)

        assert len(GitJsonNetworkWarehouse(tmp_path).list_versions(KEY)) == 1


def _seeded_via_git(root: Path) -> None:
    networks = GitJsonNetworkWarehouse(root)
    projects = GitJsonProjectWarehouse(root, networks)
    projects.create(ProjectModel(name=PROJECT))
    networks.add(
        NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa"), "created baseline"
    )


class TestAMirrorEditedOutsideGit:
    """A record git already tracks, edited through the JSON adapter directly while
    this warehouse was not looking: the newest edit wins, reconciled as a new
    version rather than silently discarded or silently kept stale.
    """

    def test_an_unchanged_mirror_costs_no_document_load(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _seeded_via_git(tmp_path)

        def fails(*args: object, **kwargs: object) -> None:
            raise AssertionError("should not load the full record for an unchanged mirror")

        monkeypatch.setattr(StoredNetwork, "load", fails)

        GitJsonNetworkWarehouse(tmp_path)  # a second construction: nothing has changed

    def test_a_diverged_network_edit_becomes_a_new_version(self, tmp_path: Path) -> None:
        _seeded_via_git(tmp_path)
        assert len(GitJsonNetworkWarehouse(tmp_path).list_versions(KEY)) == 1

        edited = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
        edited.add_or_replace(ComponentModel(name="b1", component_type="Bus"))
        JsonNetworkWarehouse(tmp_path).update(KEY, edited, "edited outside git")

        warehouse = GitJsonNetworkWarehouse(tmp_path)
        history = warehouse.list_versions(KEY)
        assert len(history) == 2
        assert history[1].parent_version_id == history[0].version_id
        assert history[1].title == "Imported an update made outside git"
        stored = warehouse.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_a_diverged_project_edit_becomes_a_new_version(self, tmp_path: Path) -> None:
        _seeded_via_git(tmp_path)
        JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).update(
            ProjectModel(name=PROJECT, description="edited outside git")
        )

        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)

        assert projects.get(PROJECT).project.description == "edited outside git"


def _with_a_bus() -> NetworkModel:
    network = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="b1", component_type="Bus"))
    return network


def _with_a_long_series_on_the_bus() -> NetworkModel:
    """Long enough for parquet, so the comparison with git's tip reads both back from it."""
    length = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1
    network = _with_a_bus()
    network.timesteps = tuple(f"t{index}" for index in range(length))
    values = [math.nan, math.inf, -math.inf, *(float(index) for index in range(length - 3))]
    bus = network.find_component(ComponentKey(name="b1", component_type="Bus"))
    assert bus is not None
    bus.set_parameter(Parameter(attribute="v_mag_pu_set", values=values), check_capability=False)
    return network


class TestAFailedPublishMarker:
    """record_mirror_publish is a second, independently-failable ref transaction
    after the ref move and mirror write. If it alone fails, the caller sees an
    error for a write that otherwise fully landed - and the mirror's marker is
    left stale, so a later scan must not mistake that staleness for a real edit
    made outside git and reconcile a duplicate version.
    """

    @pytest.mark.parametrize(
        "build_edited", [_with_a_bus, _with_a_long_series_on_the_bus], ids=["no series", "series"]
    )
    def test_a_failed_marker_publish_does_not_create_a_phantom_version_later(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        build_edited: Callable[[], NetworkModel],
    ) -> None:
        _seeded_via_git(tmp_path)
        warehouse = GitJsonNetworkWarehouse(tmp_path)
        before = len(warehouse.list_versions(KEY))

        def fails(*args: object, **kwargs: object) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(_git, "record_mirror_publish", fails)
        edited = build_edited()
        with pytest.raises(RuntimeError):
            warehouse.update(edited.network_key, edited, "v2")
        monkeypatch.undo()

        # The ref move and mirror write both landed - only the marker publish
        # failed - so the version is already there despite the raised error.
        after_failed_write = len(warehouse.list_versions(KEY))
        assert after_failed_write == before + 1

        reconstructed = GitJsonNetworkWarehouse(tmp_path)
        assert len(reconstructed.list_versions(KEY)) == after_failed_write
        stored = reconstructed.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

        # The marker is refreshed, not left stale: a third construction finds
        # nothing to reconcile either.
        third = GitJsonNetworkWarehouse(tmp_path)
        assert len(third.list_versions(KEY)) == after_failed_write

    def test_a_failed_project_marker_publish_does_not_create_a_phantom_version_later(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _seeded_via_git(tmp_path)
        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)

        def fails(*args: object, **kwargs: object) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(_git, "record_mirror_publish", fails)
        with pytest.raises(RuntimeError):
            projects.update(ProjectModel(name=PROJECT, description="v2"))
        monkeypatch.undo()

        ref = GitJsonProjectWarehouse.build_project_current_ref(encode_project_segment(PROJECT))
        sha_after_failed_write = _git.find_ref_sha(tmp_path, ref)
        assert sha_after_failed_write is not None
        version_after_failed_write = _git.read_commit_metadata(
            tmp_path, sha_after_failed_write
        ).version_number

        GitJsonNetworkWarehouse(tmp_path)  # a reconstruction, triggering the scan

        sha_after_scan = _git.find_ref_sha(tmp_path, ref)
        assert sha_after_scan == sha_after_failed_write
        assert (
            _git.read_commit_metadata(tmp_path, sha_after_scan).version_number
            == version_after_failed_write
        )
        assert (
            GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))
            .get(PROJECT)
            .project.description
            == "v2"
        )


class TestTheMigrationScanRacesALiveWriter:
    def test_a_construction_racing_a_live_write_does_not_create_a_phantom_version(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        """The scan reads a record's key, its current ref and its mirror's mtime
        with no lock held; a live write can run in full between those reads and the
        scan's divergence check, so the check compares the scan's stale captures
        against a tip and marker the write already moved past - either racing the
        write's own ref-guard into a spurious failure, or worse, succeeding and
        committing the write's own content again as a phantom "outside git" version.
        Holding the record lock for the whole scan is what rules out both.
        """
        _seeded_via_git(tmp_path)
        warehouse = GitJsonNetworkWarehouse(tmp_path)
        before = len(warehouse.list_versions(KEY))
        # The mtime pre-filter skips a record whose marker still matches before any
        # lock is taken, so the scan needs a record that looks moved to check at all.
        # Only the mtime moves here, so the check itself still finds git's own content.
        build_network_record_path(tmp_path, PROJECT, NETWORK).touch()

        entered = threading.Event()
        release = threading.Event()
        real_check = _git.is_mirror_unchanged_since_publish

        def blocking_check(root: Path, ref: str, mtime_ns: int) -> bool:
            entered.set()
            release.wait(timeout=5.0)
            return real_check(root, ref, mtime_ns)

        monkeypatch.setattr(_git, "is_mirror_unchanged_since_publish", blocking_check)

        edited = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
        edited.add_or_replace(ComponentModel(name="b1", component_type="Bus"))

        with ThreadPoolExecutor(max_workers=2) as pool:
            constructing = pool.submit(GitJsonNetworkWarehouse, tmp_path)
            assert entered.wait(timeout=5.0), "the scan did not reach its divergence check"

            writing = pool.submit(warehouse.update, KEY, edited, "v2")
            assert not wait([writing], timeout=0.5).done, (
                "the write proceeded while the scan held the record lock"
            )

            release.set()
            constructing.result(timeout=5.0)
            writing.result(timeout=5.0)

        assert len(warehouse.list_versions(KEY)) == before + 1


class TestTheScanStaysCheapToRepeat:
    """The scan reruns on every construction, so a record git already holds must cost
    no git call at all - the mtime pre-filter answers for it before any lock or
    subprocess. One ref read and one marker read per record is what a warehouse of a
    few hundred networks cannot pay every time a process starts.
    """

    def _git_calls_while_constructing(self, root: Path) -> int:
        calls = 0
        real_run, real_resolve = _git._run_git, _git.find_ref_sha

        def counting_run(*args: Any, **kwargs: Any) -> bytes:
            nonlocal calls
            calls += 1
            return real_run(*args, **kwargs)

        def counting_resolve(*args: Any, **kwargs: Any) -> str | None:
            nonlocal calls
            calls += 1
            return real_resolve(*args, **kwargs)

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(_git, "_run_git", counting_run)
            patch.setattr(_git, "find_ref_sha", counting_resolve)
            GitJsonNetworkWarehouse(root)
        return calls

    def test_reconstructing_costs_the_same_whatever_the_record_count(self, tmp_path: Path) -> None:
        few, many = tmp_path / "few", tmp_path / "many"
        _seed(few, names=("a", "b"))
        _seed(many, names=tuple(f"n{index}" for index in range(12)))
        # The import itself is the expensive pass; these are its markers being laid
        # down, which is what every construction after it reads instead.
        GitJsonNetworkWarehouse(few)
        GitJsonNetworkWarehouse(many)

        assert self._git_calls_while_constructing(many) == self._git_calls_while_constructing(few)


class TestNothingToDo:
    def test_does_nothing_for_an_empty_new_repo(self, tmp_path: Path) -> None:
        _git.create_repository_if_absent(tmp_path)

        assert _git.list_refs(tmp_path, GitJsonNetworkWarehouse.build_networks_ref()) == []
        assert _git.list_refs(tmp_path, GitJsonProjectWarehouse.build_projects_ref()) == []

    def test_a_network_removed_after_listing_is_skipped_not_crashed(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # list_network_record_paths() lists files before any lock is taken; a concurrent
        # delete landing between that listing and this record's own lock
        # acquisition leaves nothing here to import - construction must not
        # crash over it. Removing the file only once listing has already
        # returned its path is what actually reproduces that race, rather than
        # the file simply being absent from the listing itself.
        _seed(tmp_path, names=("a", "b"))
        target = build_network_record_path(tmp_path, PROJECT, "a")

        def racing_network_records(root: Path, project: str | None = None) -> list[Path]:
            found = list_network_record_paths(root, project)
            target.unlink()
            return found

        monkeypatch.setattr(_git, "list_network_record_paths", racing_network_records)

        warehouse = GitJsonNetworkWarehouse(tmp_path)

        assert warehouse.list() == [NetworkKey(project=PROJECT, name="b")]

    def test_a_project_removed_after_listing_is_skipped_not_crashed(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _seed(tmp_path, project="acme")
        _seed(tmp_path, project="other", names=("c",))
        target = build_project_record_path(tmp_path, "acme")

        def racing_project_records(root: Path) -> list[Path]:
            found = list_project_record_paths(root)
            target.unlink(missing_ok=True)
            return found

        monkeypatch.setattr(_git, "list_project_record_paths", racing_project_records)

        warehouse = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, warehouse)

        assert [record.project.name for record in projects.list()] == ["other"]

    def test_a_file_that_is_not_a_record_stops_the_import(self, tmp_path: Path) -> None:
        # Matches what the JSON adapter does with the same file: neither backend
        # passes over it.
        _seed(tmp_path)
        stray = build_network_record_path(tmp_path, "acme", "stray")
        stray.parent.mkdir(parents=True, exist_ok=True)
        stray.write_text(json.dumps({"not": "a record"}), encoding="utf-8")

        with pytest.raises(CorruptRecordError):
            GitJsonNetworkWarehouse(tmp_path)

    def test_an_invalid_project_reports_its_record_path(self, tmp_path: Path) -> None:
        broken = build_project_record_path(tmp_path, "acme")
        broken.parent.mkdir(parents=True)
        broken.write_text("{}", encoding="utf-8")

        with pytest.raises(CorruptRecordError) as raised:
            GitJsonNetworkWarehouse(tmp_path)

        assert raised.value.at == broken

    def test_a_project_file_that_cannot_be_opened_stops_the_import(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # The listing only offers a path that is a file, so a directory at the record
        # path never reaches the read; the failure has to come from opening a file.
        # Arrange
        _seed(tmp_path, names=())
        record = build_project_record_path(tmp_path, PROJECT)
        read_text = Path.read_text

        def fail_on_the_record(self: Path, *args: Any, **kwargs: Any) -> str:
            if self == record:
                raise OSError(errno.EIO, "Input/output error")
            return read_text(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", fail_on_the_record)

        # Act
        with pytest.raises(CorruptRecordError) as raised:
            GitJsonProjectWarehouse(tmp_path, GitJsonNetworkWarehouse(tmp_path))

        # Assert
        assert raised.value.at == record

    @pytest.mark.parametrize("held", [None, [], {}, 7, True], ids=str)
    def test_a_record_whose_name_is_not_a_string_stops_the_import(
        self, tmp_path: Path, held: object
    ) -> None:
        # The fields are there and hold the wrong type. These reach different
        # failures inside the encoder - iterating a non-iterable, or calling .encode
        # on a container - and every one of them has to arrive as a corrupt record
        # rather than killing construction with a raw builtin error.
        _seed(tmp_path)
        self._write_a_stray(tmp_path, {"project_name": "acme", "name": held})

        with pytest.raises(CorruptRecordError):
            GitJsonNetworkWarehouse(tmp_path)

    def test_a_record_whose_project_is_not_a_string_stops_the_import(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        self._write_a_stray(tmp_path, {"project_name": [], "name": "stray"})

        with pytest.raises(CorruptRecordError):
            GitJsonNetworkWarehouse(tmp_path)

    def _write_a_stray(self, root: Path, document: dict[str, object]) -> None:
        stray = build_network_record_path(root, "acme", "stray")
        stray.parent.mkdir(parents=True, exist_ok=True)
        stray.write_text(
            json.dumps({"created_at": "2026-01-01T00:00:00Z", "network": document}),
            encoding="utf-8",
        )

    def test_a_network_record_that_is_not_utf8_stops_the_import(self, tmp_path: Path) -> None:
        # Read before any parsing, so this raises out of `read_text` rather than out
        # of the JSON decode the guard was written for.
        _seed(tmp_path)
        build_network_record_path(tmp_path, PROJECT, NETWORK).write_bytes(
            b'{"created_at": "\xff\xfe"}'
        )

        with pytest.raises(CorruptRecordError):
            GitJsonNetworkWarehouse(tmp_path)

    def test_a_project_record_that_is_not_utf8_stops_the_import(self, tmp_path: Path) -> None:
        _seed(tmp_path)
        build_project_record_path(tmp_path, PROJECT).write_bytes(b'{"name": "\xff\xfe"}')

        with pytest.raises(CorruptRecordError):
            GitJsonNetworkWarehouse(tmp_path)


class TestAPublishMarkerNothingHereWrote:
    """The marker is read back as a plain blob at a ref, so what it holds is only ever
    as trustworthy as the ref. `_parse_mirror_publish` already answers None for a
    payload this did not write - the decode in front of it has to let it."""

    def test_a_marker_holding_no_valid_utf8_is_treated_as_absent(self, tmp_path: Path) -> None:
        networks = GitJsonNetworkWarehouse(tmp_path)
        projects = GitJsonProjectWarehouse(tmp_path, networks)
        projects.create(ProjectModel(name=PROJECT))
        networks.add(NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa"), "v1")
        ref = _git.build_network_mirror_ref(
            encode_project_segment(PROJECT), encode_segment(NETWORK)
        )
        _git.update_refs(tmp_path, [_git.RefUpdate(ref, _git.write_object(tmp_path, b"\xff\xfe"))])

        # Constructing must not die on the decode; the record is simply republished.
        back = GitJsonNetworkWarehouse(tmp_path)
        GitJsonProjectWarehouse(tmp_path, back)

        assert back.exists(KEY)
        assert JsonNetworkWarehouse(tmp_path).exists(KEY)
        # Both of those held before the reconstruction too, so they only pin the
        # no-crash half. This is what says the unreadable marker was replaced rather
        # than left to be re-read on every future construction.
        marker = _git.read_published_mirror_markers(tmp_path)[
            (encode_project_segment(PROJECT), encode_segment(NETWORK))
        ]
        assert marker.commit_sha == str(back.get_record(KEY).version.version_id)
        assert (
            marker.mtime_ns
            == build_network_record_path(tmp_path, PROJECT, NETWORK).stat().st_mtime_ns
        )


class TestANetworkHoldingALongSeries:
    """A long series left the JSON document for parquet beside it, so the import has
    to read that parquet as well as the document."""

    def _seed_with_a_long_series(self, root: Path) -> tuple[float, ...]:
        values = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
        networks = JsonNetworkWarehouse(root)
        projects = JsonProjectWarehouse(root, networks)
        projects.create(ProjectModel(name=PROJECT))
        network = NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa")
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        networks.add(network, "created baseline")
        return values

    def test_the_warehouse_constructs(self, tmp_path: Path) -> None:
        """Reading the document without its parquet raises CorruptRecordError, which
        would leave the whole warehouse unable to construct."""
        self._seed_with_a_long_series(tmp_path)

        assert GitJsonNetworkWarehouse(tmp_path).exists(KEY)

    def test_the_numbers_come_over(self, tmp_path: Path) -> None:
        values = self._seed_with_a_long_series(tmp_path)

        imported = GitJsonNetworkWarehouse(tmp_path).get_version(KEY).network
        held = imported.find_component(ComponentKey(name="gas", component_type="Generator"))

        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == values

    def test_the_document_git_holds_carries_no_inline_series(self, tmp_path: Path) -> None:
        """The import splits the document the way a save does, or it would inline every
        value it just read."""
        self._seed_with_a_long_series(tmp_path)

        GitJsonNetworkWarehouse(tmp_path)
        commit = _git.find_ref_sha(
            tmp_path,
            GitJsonNetworkWarehouse.build_network_current_ref(
                encode_project_segment(PROJECT), encode_segment(NETWORK)
            ),
        )
        assert commit is not None
        document = _git.read_blob_at_path(tmp_path, commit, f"{encode_segment(NETWORK)}.json")
        assert b'"form": "parquet"' in document
        assert b'"values"' not in document
