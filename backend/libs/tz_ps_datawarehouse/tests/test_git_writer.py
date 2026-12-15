from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import ComponentsChange, PutComponent, StorageConfig, build_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _git_writer
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import (
    FileStamp,
    read_file_stamp,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import GitWriter
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import GitSettings
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import (
    ComponentModel,
    CopiedFrom,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    VersionId,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

_FIRST = "refs/tz-ps-warehouse/networks/acme/baseline/current"
_SECOND = "refs/tz-ps-warehouse/networks/acme/baseline/versions/1"
_KEY = NetworkKey(project="acme", name="baseline")
_ENDS_BEFORE_COMMIT = r"""
import sys
for line in sys.stdin.buffer:
    if line == b"commit\n":
        sys.exit(0)
    if line in (b"start\n", b"prepare\n"):
        sys.stdout.buffer.write(line.rstrip(b"\n") + b": ok\n")
        sys.stdout.buffer.flush()
"""
_WARNS_THEN_FAILS_THE_SECOND_COMMIT = r"""
import sys
commits = 0
for line in sys.stdin.buffer:
    if line == b"commit\n":
        commits += 1
        sys.stderr.write("warning: the first\n" if commits == 1 else "fatal: the second\n")
        sys.stderr.flush()
        if commits == 2:
            sys.exit(3)
    if line in (b"start\n", b"prepare\n", b"commit\n"):
        sys.stdout.buffer.write(line.rstrip(b"\n") + b": ok\n")
        sys.stdout.buffer.flush()
"""
_WARNS_ON_EVERY_COMMIT = r"""
import sys
for line in sys.stdin.buffer:
    if line == b"commit\n":
        sys.stderr.write("warning: a ref\n")
        sys.stderr.flush()
    if line in (b"start\n", b"prepare\n", b"commit\n"):
        sys.stdout.buffer.write(line.rstrip(b"\n") + b": ok\n")
        sys.stdout.buffer.flush()
"""


_NEEDS_THE_WRITER = pytest.mark.skipif(
    not _git.can_run_git_reader(), reason="a warehouse writes in process from git 2.36"
)


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    _git.create_repository_if_absent(root)
    return root


@pytest.fixture()
def writer(repo: Path) -> Iterator[GitWriter]:
    held = GitWriter(repo, _git._build_git_command, _git._REPOSITORY_SELECTION_VARIABLES)
    yield held
    held.stop()


def _commit(repo: Path, writer: GitWriter, content: bytes) -> str:
    tree = writer.write_tree({"doc.json": writer.write_blob(content)})
    return _git.commit_tree(repo, tree, None, "v", "", 1)


def _run_git_elsewhere(repo: Path, *args: str) -> None:
    subprocess.run(_git._build_git_command(list(args)), cwd=repo, capture_output=True, check=True)


def _held_process(writer: GitWriter) -> subprocess.Popen[bytes]:
    process = writer._process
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


def test_the_writer_starts_its_process_on_the_starter_thread(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """On Linux a child process takes the nice value of the thread that starts it, and that
    value belongs to the thread. A background job runs its part at the lowest priority, so a
    writer it started would serve every request there."""
    # Arrange
    first = _commit(repo, writer, b"one")
    names = _record_the_starting_threads(monkeypatch)

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])

    # Assert
    assert names == ["git-process-starter_0"]


def test_a_transaction_moves_every_ref_it_names(repo: Path, writer: GitWriter) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")

    # Act
    writer.run_ref_transaction(
        [f"update {_FIRST} {first} {_git.UNBORN}", f"update {_SECOND} {second} {_git.UNBORN}"]
    )

    # Assert
    assert _git.find_ref_sha(repo, _FIRST) == first
    assert _git.find_ref_sha(repo, _SECOND) == second


def test_a_ref_another_writer_moved_fails_the_transaction_and_moves_nothing(
    repo: Path, writer: GitWriter
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])

    # Act
    with pytest.raises(GitCommandError):
        writer.run_ref_transaction(
            [f"update {_SECOND} {second} {_git.UNBORN}", f"update {_FIRST} {second} {second}"]
        )

    # Assert
    assert _git.find_ref_sha(repo, _FIRST) == first
    assert _git.find_ref_sha(repo, _SECOND) is None


def test_the_transaction_after_a_failed_one_runs(repo: Path, writer: GitWriter) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    with pytest.raises(GitCommandError):
        writer.run_ref_transaction([f"update {_FIRST} {second} {second}"])

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Assert
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_transactions_share_one_process(repo: Path, writer: GitWriter) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    process = _held_process(writer)

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Assert
    assert _held_process(writer) is process
    assert _git.find_ref_sha(repo, _FIRST) == second


@pytest.mark.parametrize(
    "rewritten_ns", [2_000, 1_000], ids=["within_the_same_second", "at_the_same_nanosecond"]
)
def test_a_ref_moved_and_packed_at_the_same_size_and_time_starts_a_fresh_process(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch, rewritten_ns: int
) -> None:
    # Arrange
    packed_refs = repo / ".git" / "packed-refs"
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    third = _commit(repo, writer, b"three")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    _run_git_elsewhere(repo, "pack-refs", "--all")
    size = packed_refs.stat().st_size
    second_started = packed_refs.stat().st_mtime_ns // 1_000_000_000 * 1_000_000_000
    os.utime(packed_refs, ns=(second_started, second_started + 1_000))
    writer.run_ref_transaction([f"verify {_FIRST} {first}"])
    _run_git_elsewhere(repo, "update-ref", _FIRST, second)
    _run_git_elsewhere(repo, "pack-refs", "--all")
    os.utime(packed_refs, ns=(second_started, second_started + rewritten_ns))
    assert packed_refs.stat().st_size == size
    real_start = writer._start
    starts = 0

    def counting_start() -> subprocess.Popen[bytes]:
        nonlocal starts
        starts += 1
        return real_start()

    monkeypatch.setattr(writer, "_start", counting_start)

    # Act
    with pytest.raises(GitCommandError):
        writer.run_ref_transaction([f"update {_FIRST} {third} {first}"])

    # Assert
    assert starts == 1
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_packed_refs_changed_while_prepared_runs_the_transaction_again_in_a_fresh_process(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    warmed = _held_process(writer)
    reads = 0

    def read_a_change_after_the_first_prepare(path: Path) -> FileStamp | None:
        nonlocal reads
        reads += 1
        return FileStamp(-1, -1, -1) if reads == 2 else read_file_stamp(path)

    monkeypatch.setattr(_git_writer, "read_file_stamp", read_a_change_after_the_first_prepare)

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Assert
    assert reads == 4
    assert _held_process(writer) is not warmed
    assert warmed.poll() is not None
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_a_prepare_that_fails_as_packed_refs_changes_runs_the_transaction_again_in_a_fresh_process(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    third = _commit(repo, writer, b"three")
    writer.run_ref_transaction([f"update {_FIRST} {second} {_git.UNBORN}"])
    warmed = _held_process(writer)
    reads = 0

    def read_a_change_after_the_failed_prepare(path: Path) -> FileStamp | None:
        nonlocal reads
        reads += 1
        if reads == 2:
            # What the warm git would have found, had it read packed-refs afresh.
            _run_git_elsewhere(repo, "update-ref", _FIRST, first)
            return FileStamp(-1, -1, -1)
        return read_file_stamp(path)

    monkeypatch.setattr(_git_writer, "read_file_stamp", read_a_change_after_the_failed_prepare)

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {third} {first}"])

    # Assert
    assert reads == 4
    assert _held_process(writer) is not warmed
    assert warmed.poll() is not None
    assert _git.find_ref_sha(repo, _FIRST) == third


def test_a_prepare_that_fails_with_packed_refs_unchanged_raises_git_s_error(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {second} {_git.UNBORN}"])
    real_start = writer._start
    starts = 0

    def counting_start() -> subprocess.Popen[bytes]:
        nonlocal starts
        starts += 1
        return real_start()

    monkeypatch.setattr(writer, "_start", counting_start)

    # Act
    with pytest.raises(GitCommandError, match="prepare") as raised:
        writer.run_ref_transaction([f"update {_FIRST} {first} {first}"])

    # Assert
    assert starts == 0
    assert raised.value.returncode != 0
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_an_interrupt_after_prepare_leaves_no_lock_and_the_next_transaction_runs(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    second = _commit(repo, writer, b"two")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    real_read_reply = _git_writer._read_reply

    def interrupt_before_commit(
        process: subprocess.Popen[bytes], request: bytes, reply: bytes
    ) -> None:
        if request == b"commit\n":
            raise KeyboardInterrupt
        real_read_reply(process, request, reply)

    with monkeypatch.context() as patch:
        patch.setattr(_git_writer, "_read_reply", interrupt_before_commit)
        with pytest.raises(KeyboardInterrupt):
            writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Act
    locks = list((repo / ".git" / "refs").rglob("*.lock"))
    writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Assert
    assert locks == []
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_an_interrupt_while_prepare_waits_on_packed_refs_leaves_no_lock(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    packed_refs_lock = repo / ".git" / "packed-refs.lock"
    packed_refs_lock.write_bytes(b"")
    # Long enough that a writer killing git before the lock is released strands the ref's
    # lock.
    release = threading.Timer(3.0, packed_refs_lock.unlink)

    def interrupt_while_prepared(
        process: subprocess.Popen[bytes], request: bytes, reply: bytes
    ) -> None:
        assert process.stdin is not None
        os.write(process.stdin.fileno(), request)
        if request.endswith(b"prepare\n"):
            release.start()
            raise KeyboardInterrupt
        assert process.stdout is not None and process.stdout.readline() == reply

    with monkeypatch.context() as patch:
        patch.setattr(_git_writer, "_read_reply", interrupt_while_prepared)
        with pytest.raises(KeyboardInterrupt):
            writer.run_ref_transaction([f"delete {_FIRST} {first}"])
    release.join()

    # Act
    locks = list((repo / ".git").rglob("*.lock"))
    writer.run_ref_transaction([f"delete {_FIRST} {first}"])

    # Assert
    assert locks == []
    assert _git.find_ref_sha(repo, _FIRST) is None


def test_git_waits_on_packed_refs_no_longer_than_the_writer_whatever_the_environment_sets(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    writer.stop()
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.packedRefsTimeout")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "60000")
    monkeypatch.setattr(_git_writer, "PACKED_REFS_TIMEOUT_SECONDS", 1)
    packed_refs_lock = repo / ".git" / "packed-refs.lock"
    packed_refs_lock.write_bytes(b"")
    # Ends a run where git waits out the environment's minute.
    release = threading.Timer(30.0, packed_refs_lock.unlink)
    release.start()
    started = time.monotonic()

    # Act
    try:
        with pytest.raises(GitCommandError):
            writer.run_ref_transaction([f"delete {_FIRST} {first}"])
        waited = time.monotonic() - started
    finally:
        release.cancel()
        packed_refs_lock.unlink(missing_ok=True)

    # Assert
    assert waited < 10


def test_a_process_that_ended_while_idle_is_replaced_before_the_next_transaction(
    repo: Path, writer: GitWriter
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    ended = writer._process
    assert ended is not None
    ended.kill()
    ended.wait()
    second = _commit(repo, writer, b"two")

    # Act
    writer.run_ref_transaction([f"update {_FIRST} {second} {first}"])

    # Assert
    assert writer._process is not ended
    assert _git.find_ref_sha(repo, _FIRST) == second


def test_a_process_that_ends_before_answering_start_is_replaced_once(repo: Path) -> None:
    # Arrange
    commands = [[sys.executable, "-c", "pass"]]

    def build_command(args: list[str]) -> list[str]:
        return commands.pop() if commands else _git._build_git_command(args)

    writer = GitWriter(repo, build_command, _git._REPOSITORY_SELECTION_VARIABLES)
    blob = _git.write_object(repo, b"one")
    commit = _git.commit_tree(repo, _git.write_tree(repo, {"doc.json": blob}), None, "v", "", 1)

    # Act
    try:
        writer.run_ref_transaction([f"update {_FIRST} {commit} {_git.UNBORN}"])
    finally:
        writer.stop()

    # Assert
    assert commands == []
    assert _git.find_ref_sha(repo, _FIRST) == commit


def test_a_process_that_ends_before_its_commit_reply_raises(repo: Path) -> None:
    # Arrange
    writer = GitWriter(repo, lambda _: [sys.executable, "-c", _ENDS_BEFORE_COMMIT], ())

    # Act / Assert
    try:
        with pytest.raises(GitCommandError, match="commit"):
            writer.run_ref_transaction([f"delete {_FIRST}"])
    finally:
        writer.stop()


def test_a_failure_carries_git_s_exit_code_and_only_its_own_transaction_s_stderr(
    repo: Path,
) -> None:
    # Arrange
    writer = GitWriter(
        repo, lambda _: [sys.executable, "-c", _WARNS_THEN_FAILS_THE_SECOND_COMMIT], ()
    )
    try:
        writer.run_ref_transaction([f"delete {_FIRST}"])

        # Act
        with pytest.raises(GitCommandError) as raised:
            writer.run_ref_transaction([f"delete {_SECOND}"])
    finally:
        writer.stop()

    # Assert
    assert (raised.value.returncode, raised.value.stderr) == (3, "fatal: the second")


def test_a_long_lived_process_keeps_only_its_last_transaction_s_stderr(repo: Path) -> None:
    # Arrange
    writer = GitWriter(repo, lambda _: [sys.executable, "-c", _WARNS_ON_EVERY_COMMIT], ())
    try:
        writer.run_ref_transaction([f"delete {_FIRST}"])
        writer.run_ref_transaction([f"delete {_FIRST}"])

        # Act
        writer.run_ref_transaction([f"delete {_FIRST}"])

        # Assert
        errors = writer._errors
        assert errors is not None
        # Text-mode stderr writes the platform's line ending.
        assert os.fstat(errors.fileno()).st_size == len(f"warning: a ref{os.linesep}")
    finally:
        writer.stop()


def test_a_failure_names_how_many_commands_it_held_rather_than_each(repo: Path) -> None:
    # Arrange
    writer = GitWriter(repo, lambda _: [sys.executable, "-c", _ENDS_BEFORE_COMMIT], ())

    # Act
    try:
        with pytest.raises(GitCommandError) as raised:
            writer.run_ref_transaction([f"delete {_FIRST}", f"delete {_SECOND}"])
    finally:
        writer.stop()

    # Assert
    assert raised.value.command == ["update-ref", "--stdin", "2 commands"]


def test_stop_ends_its_process(repo: Path, writer: GitWriter) -> None:
    # Arrange
    writer.run_ref_transaction([f"update {_FIRST} {_commit(repo, writer, b'one')} {_git.UNBORN}"])
    process = _held_process(writer)

    # Act
    writer.stop()

    # Assert
    assert process.poll() is not None
    assert writer._process is None


def test_a_command_holding_a_line_break_is_refused(repo: Path, writer: GitWriter) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")

    # Act
    with pytest.raises(ValueError):
        writer.run_ref_transaction([f"update {_FIRST} {first}\nupdate {_SECOND} {first}"])

    # Assert
    assert writer._process is None
    assert _git.find_ref_sha(repo, _FIRST) is None
    assert _git.find_ref_sha(repo, _SECOND) is None


def test_a_commit_message_holding_a_nul_raises_as_commit_tree_does(
    repo: Path, writer: GitWriter
) -> None:
    # Arrange
    tree = writer.write_tree({"doc.json": writer.write_blob(b"one")})

    # Act / Assert
    with pytest.raises(GitCommandError):
        _git.commit_tree(repo, tree, None, "add\0north", "", 1, writer=writer)


def test_a_date_in_the_environment_dates_the_commit_as_commit_tree_does(
    repo: Path, writer: GitWriter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    tree = writer.write_tree({"doc.json": writer.write_blob(b"one")})
    monkeypatch.setenv("GIT_AUTHOR_DATE", "1600000000 +0000")

    # Act
    commit = _git.commit_tree(repo, tree, None, "v", "", 1, writer=writer)

    # Assert
    shown = subprocess.run(
        _git._build_git_command(["show", "-s", "--format=%at", commit]),
        cwd=repo,
        capture_output=True,
        check=True,
    )
    assert shown.stdout.strip() == b"1600000000"


@pytest.mark.parametrize("has_parent_and_trailers", [False, True])
def test_a_commit_written_in_process_gets_the_id_commit_tree_gives(
    repo: Path, writer: GitWriter, has_parent_and_trailers: bool
) -> None:
    # Arrange
    tree = writer.write_tree({"doc.json": writer.write_blob(b"one")})
    parent = _commit(repo, writer, b"parent") if has_parent_and_trailers else None
    run_id = "run-1" if has_parent_and_trailers else None
    copied_from = (
        CopiedFrom(project="acme", network="source", version_id=VersionId("a" * 40))
        if has_parent_and_trailers
        else None
    )

    def commit(writer: GitWriter | None) -> str:
        return _git._commit_tree(
            repo,
            tree,
            parent,
            "add north",
            "a longer description",
            2,
            author_date=datetime(2026, 12, 4, 9, 30, 15, tzinfo=UTC),
            authoring_run_id=run_id,
            copied_from=copied_from,
            identity=_git.CommitIdentity("Ada Lovelace", "ada@example.com"),
            writer=writer,
        )

    calls = 0
    write_commit = writer.write_commit

    def counting_write_commit(content: bytes) -> str:
        nonlocal calls
        calls += 1
        return write_commit(content)

    writer.write_commit = counting_write_commit  # type: ignore[method-assign]

    # Act
    written = commit(writer)

    # Assert
    assert calls == 1
    assert written == commit(None)


def test_a_flat_tree_written_with_ls_tree_modes_matches_mktree(
    repo: Path, writer: GitWriter
) -> None:
    # Arrange
    blob = writer.write_blob(b"net")
    subtree = writer.write_tree({"p=1.parquet": blob})
    listing = f"100644 blob {blob}\tnet.json\n040000 tree {subtree}\tseries\n"

    # Act
    written = writer.write_flat_tree([("100644", "net.json", blob), ("040000", "series", subtree)])

    # Assert
    expected = subprocess.run(
        _git._build_git_command(["mktree"]),
        cwd=repo,
        input=listing.encode(),
        capture_output=True,
        check=True,
    )
    assert written == expected.stdout.decode().strip()


class TestTheWriteSwitch:
    @staticmethod
    def _build_networks(root: Path, settings: GitSettings) -> GitJsonNetworkWarehouse:
        storage = StorageConfig(root_path=str(root), warehouse_settings=settings)
        warehouse = build_persistence(build_warehouse_dependencies(storage)).warehouse
        warehouse.projects.create(ProjectModel(name="acme"))
        networks = warehouse.networks
        assert isinstance(networks, GitJsonNetworkWarehouse)
        networks.add(
            NetworkModel(project_name="acme", name="baseline", framework_name="pypsa"), "create"
        )
        return networks

    @staticmethod
    def _save_a_component(networks: GitJsonNetworkWarehouse) -> None:
        change = ComponentsChange(
            put_components=(PutComponent(ComponentModel(name="north", component_type="Bus")),)
        )
        networks.update(_KEY, change, "add north")

    @classmethod
    def _count_processes_of_a_save(
        cls, monkeypatch: pytest.MonkeyPatch, networks: GitJsonNetworkWarehouse
    ) -> int:
        started = 0
        real_popen = subprocess.Popen

        def counting_popen(*args: Any, **kwargs: Any) -> subprocess.Popen[bytes]:
            nonlocal started
            started += 1
            return real_popen(*args, **kwargs)

        # subprocess.run starts its process through this name too.
        with monkeypatch.context() as patch:
            patch.setattr(subprocess, "Popen", counting_popen)
            cls._save_a_component(networks)
        return started

    @_NEEDS_THE_WRITER
    def test_on_a_save_that_writes_no_series_starts_no_git(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = self._build_networks(tmp_path / "root", GitSettings())
        writer = networks.reads.writer
        assert writer is not None
        process = writer._process

        # Act
        started = self._count_processes_of_a_save(monkeypatch, networks)

        # Assert
        assert started == 0
        assert process is not None and writer._process is process

    def test_off_a_save_starts_git_again(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = self._build_networks(tmp_path / "root", GitSettings(in_process_writes=False))

        # Act
        started = self._count_processes_of_a_save(monkeypatch, networks)

        # Assert
        assert networks.reads.writer is None
        assert started > 0

    def test_a_sha256_repository_gets_no_writer(self, tmp_path: Path) -> None:
        # Arrange
        root = tmp_path / "root"
        root.mkdir()
        initialized = subprocess.run(
            _git._build_git_command(["init", "--quiet", "--object-format=sha256"]),
            cwd=root,
            capture_output=True,
        )
        if initialized.returncode != 0:
            pytest.skip("this git cannot make a SHA-256 repository")
        storage = StorageConfig(root_path=str(root), warehouse_settings=GitSettings())

        # Act
        networks = build_persistence(build_warehouse_dependencies(storage)).warehouse.networks

        # Assert
        assert isinstance(networks, GitJsonNetworkWarehouse)
        assert networks.reads.writer is None

    def test_a_root_whose_git_is_a_file_gets_no_writer(self, tmp_path: Path) -> None:
        # Arrange
        root = tmp_path / "root"
        root.mkdir()
        subprocess.run(
            _git._build_git_command(
                ["init", "--quiet", f"--separate-git-dir={tmp_path / 'elsewhere.git'}"]
            ),
            cwd=root,
            capture_output=True,
            check=True,
        )
        assert (root / ".git").is_file()
        storage = StorageConfig(root_path=str(root), warehouse_settings=GitSettings())

        # Act
        networks = build_persistence(build_warehouse_dependencies(storage)).warehouse.networks

        # Assert
        assert isinstance(networks, GitJsonNetworkWarehouse)
        assert networks.reads.writer is None

    @pytest.mark.parametrize(
        ("encoding", "can_write"),
        [
            ("ISO-8859-1", False),
            ("UTF-8 ", False),
            pytest.param("UTF8", True, marks=_NEEDS_THE_WRITER),
            pytest.param("Utf-8", True, marks=_NEEDS_THE_WRITER),
        ],
    )
    def test_only_a_utf_8_commit_encoding_can_write_in_process(
        self, repo: Path, encoding: str, can_write: bool
    ) -> None:
        # Arrange
        _run_git_elsewhere(repo, "config", "i18n.commitEncoding", encoding)

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is can_write

    def test_an_object_format_the_environment_sets_cannot_hide_a_sha256_repository(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        root = tmp_path / "root"
        root.mkdir()
        initialized = subprocess.run(
            _git._build_git_command(["init", "--quiet", "--object-format=sha256"]),
            cwd=root,
            capture_output=True,
        )
        if initialized.returncode != 0:
            pytest.skip("this git cannot make a SHA-256 repository")
        monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
        monkeypatch.setenv("GIT_CONFIG_KEY_0", "extensions.objectFormat")
        monkeypatch.setenv("GIT_CONFIG_VALUE_0", "sha1")

        # Act
        found = _git.can_write_in_process(root)

        # Assert
        assert found is False

    @pytest.mark.parametrize(
        ("key", "value"),
        [
            ("core.fsync", "loose-object"),
            ("core.fsyncObjectFiles", "true"),
            ("core.sharedRepository", "group"),
        ],
    )
    def test_a_repository_that_syncs_or_shares_objects_its_own_way_cannot_write_in_process(
        self, repo: Path, key: str, value: str
    ) -> None:
        # Arrange
        _run_git_elsewhere(repo, "config", key, value)

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is False

    def test_a_relative_hooks_path_cannot_write_in_process(self, repo: Path) -> None:
        # Arrange
        _run_git_elsewhere(repo, "config", "core.hooksPath", "hooks")

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is False

    @_NEEDS_THE_WRITER
    def test_an_absolute_hooks_path_can_write_in_process(self, repo: Path, tmp_path: Path) -> None:
        # Arrange
        _run_git_elsewhere(repo, "config", "core.hooksPath", str(tmp_path / "hooks"))

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is True

    def test_a_git_config_file_commit_tree_ignores_cannot_hide_the_repository_s_encoding(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        _run_git_elsewhere(repo, "config", "i18n.commitEncoding", "ISO-8859-1")
        elsewhere = tmp_path / "elsewhere.gitconfig"
        elsewhere.write_bytes(b"[user]\n\tname = Ada\n")
        monkeypatch.setenv("GIT_CONFIG", str(elsewhere))

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is False

    def test_a_compatibility_object_format_cannot_write_in_process(
        self, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        # From the environment, because a git built without its support refuses to open a
        # repository whose own config sets it.
        monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
        monkeypatch.setenv("GIT_CONFIG_KEY_0", "extensions.compatObjectFormat")
        monkeypatch.setenv("GIT_CONFIG_VALUE_0", "sha256")

        # Act
        found = _git.can_write_in_process(repo)

        # Assert
        assert found is False

    @_NEEDS_THE_WRITER
    def test_the_saved_version_reads_back_and_passes_fsck(self, tmp_path: Path) -> None:
        # Arrange
        root = tmp_path / "root"
        networks = self._build_networks(root, GitSettings())

        # Act
        self._save_a_component(networks)

        # Assert
        assert networks.reads.writer is not None
        read = networks.get_version(_KEY)
        assert read.version.title == "add north"
        assert [component.name for component in read.network.components] == ["north"]
        checked = subprocess.run(
            _git._build_git_command(["fsck", "--strict"]), cwd=root, capture_output=True
        )
        assert (checked.returncode, checked.stderr) == (0, b"")

    @_NEEDS_THE_WRITER
    def test_gc_stops_the_ref_writer(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        networks = self._build_networks(tmp_path / "root", GitSettings())
        writer = networks.reads.writer
        assert writer is not None and writer._process is not None
        real_gc = _git.run_garbage_collection_when_due
        held_when_gc_started: list[object] = []

        def gc_noting_the_writer(root: Path, marker: Path) -> None:
            held_when_gc_started.append(writer._process)
            real_gc(root, marker)

        monkeypatch.setattr(_git, "run_garbage_collection_when_due", gc_noting_the_writer)

        # Act
        networks.run_garbage_collection_when_due()

        # Assert
        assert held_when_gc_started == [None]
        assert writer._process is None
