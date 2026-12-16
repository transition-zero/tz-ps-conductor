from __future__ import annotations

import os
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _git_objects
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_objects import (
    build_commit_content,
    build_tree_content,
    is_writable_identity,
    write_loose_object,
    write_nested_tree,
)

_DOCUMENT = b'{\n  "a": 1\n}\n'
_MESSAGE = (
    "Añadir generadores\n\nUna descripción.\n\nStatus: draft\nWritten-At: 2026-12-04T10:00:00+00:00"
    "\nVersion-Number: 3\n"
).encode()


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    _git.create_repository_if_absent(root)
    return root


def _git_dir(repo: Path) -> Path:
    return repo / ".git"


def _run_git(
    repo: Path,
    *args: str,
    input_bytes: bytes | None = None,
    environment: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        _git._build_git_command(list(args)),
        cwd=repo,
        input=input_bytes,
        capture_output=True,
        check=True,
        env=None if environment is None else {**os.environ, **environment},
    )


def _ask_git(repo: Path, *args: str, input_bytes: bytes | None = None) -> str:
    return _run_git(repo, *args, input_bytes=input_bytes).stdout.decode("utf-8").strip()


def _hash_with_git(repo: Path, content: bytes) -> str:
    return _ask_git(repo, "hash-object", "-w", "--stdin", input_bytes=content)


def _write_tree_with_git(repo: Path, files: dict[str, str]) -> str:
    listing = "".join(f"100644 {blob_id}\t{name}\0" for name, blob_id in sorted(files.items()))
    with tempfile.TemporaryDirectory() as scratch:
        environment = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        _run_git(
            repo,
            "update-index",
            "-z",
            "--index-info",
            input_bytes=listing.encode("utf-8"),
            environment=environment,
        )
        return _run_git(repo, "write-tree", environment=environment).stdout.decode().strip()


def _commit_with_git(repo: Path, tree: str, parent: str | None, seconds: int) -> str:
    stamp = f"{seconds} +0000"
    environment = {
        "GIT_AUTHOR_NAME": "Jüan Pérez",
        "GIT_AUTHOR_EMAIL": "juan@example.com",
        "GIT_AUTHOR_DATE": stamp,
        "GIT_COMMITTER_NAME": "Jüan Pérez",
        "GIT_COMMITTER_EMAIL": "juan@example.com",
        "GIT_COMMITTER_DATE": stamp,
    }
    args = ["commit-tree", tree] + ([] if parent is None else ["-p", parent])
    return (
        _run_git(repo, *args, input_bytes=_MESSAGE, environment=environment).stdout.decode().strip()
    )


def _write_commit(repo: Path, tree: str, parent: str | None, seconds: int) -> str:
    content = build_commit_content(
        tree, parent, "Jüan Pérez", "juan@example.com", seconds, _MESSAGE
    )
    return write_loose_object(_git_dir(repo), "commit", content)


def _write_nested_files(repo: Path) -> dict[str, str]:
    contents = {
        "net.json": b"net",
        "series/p=1.parquet": b"one",
        "series/p=10.parquet": b"ten",
        "series-aggregates.parquet": b"aggregates",
        "run-values.parquet": b"values",
    }
    return {
        path: write_loose_object(_git_dir(repo), "blob", content)
        for path, content in contents.items()
    }


def test_a_blob_gets_the_id_hash_object_gives(repo: Path) -> None:
    # Act
    written = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)

    # Assert
    assert written == _hash_with_git(repo, _DOCUMENT)
    assert _run_git(repo, "cat-file", "-p", written).stdout == _DOCUMENT


def test_an_empty_blob_gets_the_id_hash_object_gives(repo: Path) -> None:
    written = write_loose_object(_git_dir(repo), "blob", b"")

    assert written == _hash_with_git(repo, b"")


def test_a_nested_tree_gets_the_id_write_tree_gives(repo: Path) -> None:
    # Arrange
    files = _write_nested_files(repo)

    # Act
    written = write_nested_tree(_git_dir(repo), files)

    # Assert
    assert written == _write_tree_with_git(repo, files)


def test_a_flat_tree_gets_the_id_mktree_gives(repo: Path) -> None:
    # Arrange
    blob = write_loose_object(_git_dir(repo), "blob", b"net")
    subtree = write_nested_tree(_git_dir(repo), {"p=1.parquet": blob})
    entries = [
        ("100644", "series-aggregates.parquet", blob),
        ("40000", "series", subtree),
        ("100644", "net.json", blob),
    ]
    listing = "".join(
        f"{mode} {'tree' if mode == '40000' else 'blob'} {object_id}\t{name}\n"
        for mode, name, object_id in entries
    )

    # Act
    written = write_loose_object(_git_dir(repo), "tree", build_tree_content(entries))

    # Assert
    assert written == _ask_git(repo, "mktree", input_bytes=listing.encode())


@pytest.mark.parametrize("has_parent", [False, True])
def test_a_commit_gets_the_id_commit_tree_gives(repo: Path, has_parent: bool) -> None:
    # Arrange
    tree = write_nested_tree(_git_dir(repo), _write_nested_files(repo))
    parent = _commit_with_git(repo, tree, None, 1_700_000_000) if has_parent else None

    # Act
    written = _write_commit(repo, tree, parent, 1_765_000_000)

    # Assert
    assert written == _commit_with_git(repo, tree, parent, 1_765_000_000)


def test_writing_an_object_already_held_leaves_it_and_freshens_its_time(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)
    held = _git_dir(repo) / "objects" / first[:2] / first[2:]
    os.utime(held, (1_000_000_000, 1_000_000_000))
    scratch_files: list[str] = []
    real_open_scratch_file = _git_objects._open_scratch_file

    def counting_open_scratch_file(objects: Path) -> tuple[int, str]:
        handle, path = real_open_scratch_file(objects)
        scratch_files.append(path)
        return handle, path

    monkeypatch.setattr(_git_objects, "_open_scratch_file", counting_open_scratch_file)

    # Act
    second = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)

    # Assert
    assert first == second
    assert scratch_files == []
    assert [path.name for path in held.parent.iterdir()] == [first[2:]]
    assert held.stat().st_mtime > 1_000_000_000


@pytest.mark.skipif(os.name == "nt", reason="Windows has no umask over file modes")
def test_an_object_is_written_read_only_through_the_umask(repo: Path) -> None:
    # Arrange
    previous = os.umask(0o077)

    # Act
    try:
        written = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)
    finally:
        os.umask(previous)

    # Assert
    held = _git_dir(repo) / "objects" / written[:2] / written[2:]
    assert held.stat().st_mode & 0o777 == 0o400


@pytest.mark.skipif(os.name == "nt", reason="Windows has no umask over file modes")
def test_a_scratch_file_left_by_a_failed_write_is_removed_without_widening_its_mode(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    modes: list[int] = []
    real_unlink = os.unlink

    def fail_the_rename(scratch: str, target: Path) -> None:
        raise OSError("the rename failed")

    def noting_unlink(path: str) -> None:
        modes.append(os.stat(path).st_mode & 0o777)
        real_unlink(path)

    monkeypatch.setattr(_git_objects, "_write_into_place", fail_the_rename)
    monkeypatch.setattr(os, "unlink", noting_unlink)
    previous = os.umask(0o077)

    # Act
    try:
        with pytest.raises(OSError, match="the rename failed"):
            write_loose_object(_git_dir(repo), "blob", _DOCUMENT)
    finally:
        os.umask(previous)

    # Assert
    assert modes == [0o400]
    assert not list((_git_dir(repo) / "objects").glob("tmp_obj_*"))


def test_an_object_another_writer_stores_first_is_freshened_and_leaves_no_scratch_file(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)
    held = _git_dir(repo) / "objects" / first[:2] / first[2:]
    os.utime(held, (1_000_000_000, 1_000_000_000))
    real_utime = os.utime
    utimes = 0

    def absent_on_the_first_check(*args: Any, **kwargs: Any) -> None:
        nonlocal utimes
        utimes += 1
        if utimes == 1:
            raise FileNotFoundError(args[0])
        real_utime(*args, **kwargs)

    monkeypatch.setattr(os, "utime", absent_on_the_first_check)

    # Act
    second = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)

    # Assert
    assert second == first
    assert list((_git_dir(repo) / "objects").glob("tmp_obj_*")) == []
    assert held.stat().st_mtime > 1_000_000_000


def test_an_object_directory_pruned_before_the_rename_is_made_again(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    real_replace = os.replace
    replaces = 0

    def prune_the_directory_first(scratch: str, target: Path) -> None:
        nonlocal replaces
        replaces += 1
        if replaces == 1:
            Path(target).parent.rmdir()
        real_replace(scratch, target)

    monkeypatch.setattr(os, "replace", prune_the_directory_first)

    # Act
    written = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)

    # Assert
    assert replaces == 2
    assert _run_git(repo, "cat-file", "-p", written).stdout == _DOCUMENT


def test_a_scratch_file_held_for_a_moment_is_renamed_once_it_is_free(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    real_replace = os.replace
    replaces = 0
    pauses: list[float] = []

    def refuse_twice(scratch: str, target: Path) -> None:
        nonlocal replaces
        replaces += 1
        if replaces <= 2:
            raise PermissionError(scratch)
        real_replace(scratch, target)

    monkeypatch.setattr(os, "replace", refuse_twice)
    monkeypatch.setattr(time, "sleep", pauses.append)

    # Act
    written = write_loose_object(_git_dir(repo), "blob", _DOCUMENT)

    # Assert
    assert pauses == [0.01, 0.02]
    assert _run_git(repo, "cat-file", "-p", written).stdout == _DOCUMENT


def test_every_object_passes_fsck(repo: Path) -> None:
    # Arrange
    write_loose_object(_git_dir(repo), "blob", b"")
    tree = write_nested_tree(_git_dir(repo), _write_nested_files(repo))
    parent = _write_commit(repo, tree, None, 1_700_000_000)
    tip = _write_commit(repo, tree, parent, 1_765_000_000)
    _run_git(repo, "update-ref", "HEAD", tip)

    # Act
    checked = _run_git(repo, "fsck", "--strict")

    # Assert
    assert checked.stderr == b""


@pytest.mark.parametrize(
    ("name", "email", "writable"),
    [
        ("James", "j@x", True),
        ("Jüan Pérez", "j@x", True),
        ("<James", "j@x", False),
        ("Ja<mes", "j@x", False),
        ("James.", "j@x", False),
        (" James", "j@x", False),
        ("James\\", "j@x", False),
        ("James\x01", "j@x", False),
        ("James", "j@x\n", False),
        ("James", "j@x\0", False),
        ("", "j@x", False),
        ("James", "", False),
    ],
)
def test_an_identity_git_would_trim_is_not_writable(name: str, email: str, writable: bool) -> None:
    assert is_writable_identity(name, email) is writable
