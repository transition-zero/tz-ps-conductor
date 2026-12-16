from __future__ import annotations

import os
import subprocess
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import StorageConfig, build_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import GitReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import GitSettings
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

_REF = "refs/tz-ps-warehouse/networks/acme/baseline/current"


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    _git.create_repository_if_absent(root)
    return root


@pytest.fixture()
def reader(repo: Path) -> Iterator[GitReader]:
    held = _git.build_git_reader(repo)
    yield held
    held.stop()


@pytest.fixture()
def stated_git_version(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[[str], None]]:
    """Has ``git version`` answer the given line, as a git this machine lacks would."""

    def state(output: str) -> None:
        monkeypatch.setattr(_git, "_read_git_version", lambda: output)
        _git.can_run_git_reader.cache_clear()

    yield state
    _git.can_run_git_reader.cache_clear()


def _run_git_elsewhere(repo: Path, *args: str, input_bytes: bytes | None = None) -> str:
    """A git process of its own, as another writer of the repository would be."""
    return (
        subprocess.run(
            _git._build_git_command(list(args)),
            cwd=repo,
            input=input_bytes,
            capture_output=True,
            check=True,
        )
        .stdout.decode("utf-8")
        .strip()
    )


def _commit(repo: Path, content: bytes) -> str:
    tree_sha = _git.write_tree(repo, {"doc.json": _git.write_object(repo, content)})
    return _git.commit_tree(repo, tree_sha, None, "v", "", 1)


def _held_process(reader: GitReader) -> subprocess.Popen[bytes]:
    process = reader._process
    assert process is not None
    return process


def _record_the_starting_threads(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The name of the thread that starts each child process while the test runs."""
    names: list[str] = []
    start = subprocess.Popen

    def record(*arguments: Any, **named: Any) -> subprocess.Popen[Any]:
        names.append(threading.current_thread().name)
        return start(*arguments, **named)

    monkeypatch.setattr(subprocess, "Popen", record)
    return names


class TestTheSharedProcessTakesNoCallerSPriority:
    """On Linux a child process takes the nice value of the thread that starts it, and that
    value belongs to the thread. A background job runs its part at the lowest priority, so a
    reader it started would answer every request there."""

    def test_the_reader_starts_its_process_on_the_starter_thread(
        self, repo: Path, reader: GitReader, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        _run_git_elsewhere(repo, "update-ref", _REF, _commit(repo, b"one"))
        names = _record_the_starting_threads(monkeypatch)

        # Act
        _git.find_ref_sha(repo, _REF, reader=reader)

        # Assert
        assert names == ["git-process-starter_0"]


class TestTheReaderSeesWhatAnotherProcessWrites:
    def test_a_ref_moved_after_the_reader_started_reads_as_its_new_commit(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        first = _commit(repo, b"one")
        _run_git_elsewhere(repo, "update-ref", _REF, first)
        assert _git.find_ref_sha(repo, _REF, reader=reader) == first
        second = _commit(repo, b"two")

        # Act
        _run_git_elsewhere(repo, "update-ref", _REF, second)

        # Assert
        assert _git.find_ref_sha(repo, _REF, reader=reader) == second
        assert _git.read_blob_at_path(repo, second, "doc.json", reader=reader) == b"two"

    def test_a_ref_held_only_in_packed_refs_reads_as_its_new_commit(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        first = _commit(repo, b"one")
        _run_git_elsewhere(repo, "update-ref", _REF, first)
        _run_git_elsewhere(repo, "pack-refs", "--all")
        assert _git.find_ref_sha(repo, _REF, reader=reader) == first
        second = _commit(repo, b"two")

        # Act
        _run_git_elsewhere(repo, "update-ref", _REF, second)
        _run_git_elsewhere(repo, "pack-refs", "--all")

        # Assert
        assert not (repo / ".git" / _REF).exists()
        assert _git.find_ref_sha(repo, _REF, reader=reader) == second

    def test_packed_refs_rewritten_at_the_same_size_and_time_reads_as_its_new_commit(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        packed_refs = repo / ".git" / "packed-refs"
        first = _commit(repo, b"one")
        second = _commit(repo, b"two")
        _run_git_elsewhere(repo, "update-ref", _REF, first)
        _run_git_elsewhere(repo, "pack-refs", "--all")
        size = packed_refs.stat().st_size
        second_started = packed_refs.stat().st_mtime_ns // 1_000_000_000 * 1_000_000_000
        os.utime(packed_refs, ns=(second_started, second_started + 1_000))
        assert _git.find_ref_sha(repo, _REF, reader=reader) == first

        # Act
        _run_git_elsewhere(repo, "update-ref", _REF, second)
        _run_git_elsewhere(repo, "pack-refs", "--all")
        os.utime(packed_refs, ns=(second_started, second_started + 2_000))

        # Assert
        assert packed_refs.stat().st_size == size
        assert _git.find_ref_sha(repo, _REF, reader=reader) == second


class TestTheSizeOfAnObject:
    def test_it_is_the_size_the_object_holds(self, repo: Path, reader: GitReader) -> None:
        # Arrange
        commit_sha = _commit(repo, b"one")
        (entry,) = [
            found
            for found in _git.list_tree_entries(repo, commit_sha, reader=reader)
            if found.name == "doc.json"
        ]

        # Act, Assert
        assert reader.find_object_size(entry.sha) == 3

    def test_a_missing_object_is_none(self, repo: Path, reader: GitReader) -> None:
        assert reader.find_object_size("0" * 40) is None


class TestAnAbsentNameReadsAsItDidWithoutTheReader:
    def test_a_missing_ref_is_none(self, repo: Path, reader: GitReader) -> None:
        assert _git.find_ref_sha(repo, _REF, reader=reader) is None
        assert _git.find_ref_sha(repo, _REF) is None

    def test_a_missing_path_raises_git_command_error(self, repo: Path, reader: GitReader) -> None:
        # Arrange
        commit_sha = _commit(repo, b"one")

        # Act / Assert
        with pytest.raises(GitCommandError):
            _git.read_blob_at_path(repo, commit_sha, "no such file.json", reader=reader)
        with pytest.raises(GitCommandError):
            _git.read_blob_at_path(repo, commit_sha, "no such file.json")

    def test_a_missing_path_among_several_is_none_and_the_others_still_read(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        commit_sha = _commit(repo, b"one")
        entries = [(commit_sha, "no such file.json"), (commit_sha, "doc.json")]

        # Act
        found = _git.read_blobs_at_paths(repo, entries, reader=reader)

        # Assert
        assert found == _git.read_blobs_at_paths(repo, entries) == [None, b"one"]


class TestABrokenReplyRestartsTheReader:
    def test_the_call_whose_reply_breaks_raises_and_the_next_call_answers(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        commit_sha = _commit(repo, b"one")
        assert _git.read_blob_at_path(repo, commit_sha, "doc.json", reader=reader) == b"one"
        broken = _held_process(reader)
        broken.kill()
        broken.wait()

        # Act
        with pytest.raises(GitCommandError):
            _git.read_blob_at_path(repo, commit_sha, "doc.json", reader=reader)
        answer = _git.read_blob_at_path(repo, commit_sha, "doc.json", reader=reader)

        # Assert
        assert answer == b"one"
        assert _held_process(reader) is not broken


class TestStoppingTheReader:
    def test_stop_ends_its_git_process(self, repo: Path, reader: GitReader) -> None:
        # Arrange
        _git.find_ref_sha(repo, _REF, reader=reader)
        process = _held_process(reader)

        # Act
        reader.stop()

        # Assert
        assert process.poll() is not None
        assert reader._process is None

    def test_the_persistence_stop_ends_the_warehouse_reader(self, tmp_path: Path) -> None:
        # Arrange
        persistence = build_persistence(
            build_warehouse_dependencies(StorageConfig(root_path=str(tmp_path / "root")))
        )
        networks = persistence.warehouse.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)
        reader = networks.reads.reader
        assert reader is not None
        networks.exists(NetworkKey(project="acme", name="baseline"))
        process = _held_process(reader)

        # Act
        persistence.stop()

        # Assert
        assert process.poll() is not None


class TestGarbageCollection:
    def test_gc_runs_with_no_reader_process_and_leaves_none(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A process the reader keeps holds the packs it read open, so one alive across gc
        keeps the packs gc replaces, deleted but holding their disk space or, on Windows,
        on disk."""
        # Arrange
        networks = TestTheSwitch._build_networks(tmp_path, GitSettings())
        key = NetworkKey(project="acme", name="baseline")
        networks.get_version(key)
        reader = networks.reads.reader
        assert reader is not None and reader._process is not None
        real_gc = _git.run_garbage_collection_when_due
        held_when_gc_started: list[object] = []

        def gc_with_a_read_during_it(root: Path, marker: Path) -> None:
            held_when_gc_started.append(reader._process)
            networks.get_version(key)
            real_gc(root, marker)

        monkeypatch.setattr(_git, "run_garbage_collection_when_due", gc_with_a_read_during_it)

        # Act
        networks.run_garbage_collection_when_due()

        # Assert
        assert held_when_gc_started == [None]
        assert reader._process is None


class TestATreeReadThroughTheReader:
    @staticmethod
    def _build_commit(repo: Path) -> str:
        names = {
            "netwörk é.json": b"top",
            "series/component_type=gén é/attribute=p max/data 0.parquet": b"a",
            "series/component_type=gén é/attribute=p max/data_1.parquet": b"b",
            "series/plain.parquet": b"c",
        }
        entries = {name: _git.write_object(repo, content) for name, content in names.items()}
        return _git.commit_tree(repo, _git.write_tree(repo, entries), None, "v", "", 1)

    def test_its_top_level_matches_ls_tree_with_each_name_unquoted(
        self, repo: Path, reader: GitReader
    ) -> None:
        """``ls-tree`` without ``-z`` quotes a name that is not ASCII; the reader answers
        the name itself. Every name the warehouse writes is ASCII."""
        # Arrange
        commit_sha = self._build_commit(repo)

        # Act
        entries = _git.list_tree_entries(repo, commit_sha, reader=reader)

        # Assert
        listed = _git.list_tree_entries(repo, commit_sha)
        assert [entry[:3] for entry in entries] == [entry[:3] for entry in listed]
        assert [entry.name for entry in entries] == ["netwörk é.json", "series"]

    def test_every_file_under_a_directory_matches_ls_tree(
        self, repo: Path, reader: GitReader
    ) -> None:
        # Arrange
        commit_sha = self._build_commit(repo)

        # Act
        blobs = _git.list_blobs_under(repo, commit_sha, "series", reader=reader)

        # Assert
        assert sorted(blobs) == sorted(_git.list_blobs_under(repo, commit_sha, "series"))
        assert len(blobs) == 3

    def test_a_directory_the_commit_does_not_hold_lists_nothing(
        self, repo: Path, reader: GitReader
    ) -> None:
        commit_sha = self._build_commit(repo)

        assert _git.list_blobs_under(repo, commit_sha, "absent", reader=reader) == []


class TestTheSwitch:
    @staticmethod
    def _build_networks(tmp_path: Path, settings: GitSettings) -> GitJsonNetworkWarehouse:
        storage = StorageConfig(root_path=str(tmp_path / "root"), warehouse_settings=settings)
        warehouse = build_persistence(build_warehouse_dependencies(storage)).warehouse
        warehouse.projects.create(ProjectModel(name="acme"))
        networks = warehouse.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)
        networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="pypsa"), "create"
        )
        return networks

    @staticmethod
    def _count_git_processes(
        monkeypatch: pytest.MonkeyPatch, networks: GitJsonNetworkWarehouse
    ) -> int:
        calls = 0
        real_run = _git._run_git

        def counting_run(*args: Any, **kwargs: Any) -> bytes:
            nonlocal calls
            calls += 1
            return real_run(*args, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(_git, "_run_git", counting_run)
            networks.get_record(NetworkKey(project="acme", name="baseline"))
        return calls

    def test_off_every_read_starts_git_again(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = self._build_networks(tmp_path, GitSettings(long_lived_reader=False))

        # Act
        calls = self._count_git_processes(monkeypatch, networks)

        # Assert
        assert networks.reads.reader is None
        assert calls > 0

    def test_on_a_record_read_starts_no_git(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = self._build_networks(tmp_path, GitSettings())

        # Act
        calls = self._count_git_processes(monkeypatch, networks)

        # Assert
        assert networks.reads.reader is not None
        assert calls == 0

    def test_on_a_git_older_than_2_36_every_read_starts_git_again(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
        stated_git_version: Callable[[str], None],
    ) -> None:
        # Arrange
        stated_git_version("git version 2.34.1")
        networks = self._build_networks(tmp_path, GitSettings())

        # Act
        calls = self._count_git_processes(monkeypatch, networks)

        # Assert
        assert networks.reads.reader is None
        assert calls > 0
        assert "git version 2.34.1 is older than git 2.36" in caplog.text


class TestTheVersionCheck:
    @pytest.mark.parametrize(
        ("output", "can_run"),
        [
            ("git version 2.47.1.windows.1", True),
            ("git version 2.39.5 (Apple Git-154)", True),
            ("git version 2.36.0", True),
            ("git version 2.35.9", False),
            ("git version 1.40.0", False),
            ("", False),
        ],
    )
    def test_the_reader_runs_from_git_2_36(
        self, output: str, can_run: bool, stated_git_version: Callable[[str], None]
    ) -> None:
        stated_git_version(output)

        assert _git.can_run_git_reader() is can_run

    def test_the_installed_git_can_run_the_reader(self) -> None:
        _git.can_run_git_reader.cache_clear()

        assert _git.can_run_git_reader()
