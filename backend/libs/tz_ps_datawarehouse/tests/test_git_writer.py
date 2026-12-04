from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import GitWriter
from tz_ps_datawarehouse.errors import GitCommandError

_FIRST = "refs/tz-ps-warehouse/networks/acme/baseline/current"
_SECOND = "refs/tz-ps-warehouse/networks/acme/baseline/versions/1"
_ENDS_BEFORE_COMMIT = r"""
import sys
for line in sys.stdin.buffer:
    if line == b"commit\n":
        sys.exit(0)
    if line in (b"start\n", b"prepare\n"):
        sys.stdout.buffer.write(line.rstrip(b"\n") + b": ok\n")
        sys.stdout.buffer.flush()
"""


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


def _held_process(writer: GitWriter) -> subprocess.Popen[bytes]:
    process = writer._process
    assert process is not None
    return process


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


def test_a_broken_process_raises_and_the_next_transaction_runs(
    repo: Path, writer: GitWriter
) -> None:
    # Arrange
    first = _commit(repo, writer, b"one")
    writer.run_ref_transaction([f"update {_FIRST} {first} {_git.UNBORN}"])
    broken = _held_process(writer)
    broken.kill()
    broken.wait()

    # Act
    with pytest.raises(GitCommandError):
        writer.run_ref_transaction([f"delete {_FIRST} {first}"])
    writer.run_ref_transaction([f"delete {_FIRST} {first}"])

    # Assert
    assert _git.find_ref_sha(repo, _FIRST) is None
    assert _held_process(writer) is not broken


def test_a_process_that_ends_before_its_commit_reply_raises(repo: Path) -> None:
    # Arrange
    writer = GitWriter(repo, lambda _: [sys.executable, "-c", _ENDS_BEFORE_COMMIT], ())

    # Act / Assert
    try:
        with pytest.raises(GitCommandError, match="commit"):
            writer.run_ref_transaction([f"delete {_FIRST}"])
    finally:
        writer.stop()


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
