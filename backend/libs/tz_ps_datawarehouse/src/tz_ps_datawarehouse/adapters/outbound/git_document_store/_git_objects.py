from __future__ import annotations

import contextlib
import hashlib
import os
import tempfile
import zlib
from collections.abc import Mapping, Sequence
from pathlib import Path

# git's default core.loosecompression.
_LOOSE_COMPRESSION = 1

# What git strips from either end of a name or email, with every byte up to space. Git 2.56
# keeps a "."; an older git strips it.
_TRIMMED = ".,:;<>\"\\'"


def write_loose_object(git_dir: Path, kind: str, content: bytes) -> str:
    raw = f"{kind} {len(content)}\0".encode() + content
    object_id = hashlib.sha1(raw).hexdigest()
    target = git_dir / "objects" / object_id[:2] / object_id[2:]
    if _is_freshened(target):
        return object_id
    target.parent.mkdir(parents=True, exist_ok=True)
    handle, scratch = tempfile.mkstemp(prefix="tmp_obj_", dir=git_dir / "objects")
    try:
        with os.fdopen(handle, "wb") as sink:
            sink.write(zlib.compress(raw, _LOOSE_COMPRESSION))
        os.chmod(scratch, 0o444)
        try:
            os.replace(scratch, target)
        except OSError:
            # Another writer stored the same object first, and Windows will not replace a
            # read-only file.
            if not _is_freshened(target):
                raise
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.chmod(scratch, 0o644)
            os.unlink(scratch)
    return object_id


def _is_freshened(target: Path) -> bool:
    """Git bumps the modified time of an object it is asked to write again, so that a gc
    beside the write cannot prune it as old and unreachable before a ref reaches it."""
    try:
        os.utime(target)
    except OSError:
        return False
    return True


def build_tree_content(entries: Sequence[tuple[str, str, str]]) -> bytes:
    def build_sort_key(entry: tuple[str, str, str]) -> bytes:
        mode, name, _ = entry
        return (name + "/" if mode == "40000" else name).encode("utf-8")

    return b"".join(
        f"{mode} {name}\0".encode() + bytes.fromhex(object_id)
        for mode, name, object_id in sorted(entries, key=build_sort_key)
    )


def write_nested_tree(git_dir: Path, files: Mapping[str, str]) -> str:
    here: list[tuple[str, str, str]] = []
    below: dict[str, dict[str, str]] = {}
    for path, blob_id in files.items():
        head, _, rest = path.partition("/")
        if rest:
            below.setdefault(head, {})[rest] = blob_id
        else:
            here.append(("100644", head, blob_id))
    for directory, inside in below.items():
        here.append(("40000", directory, write_nested_tree(git_dir, inside)))
    return write_loose_object(git_dir, "tree", build_tree_content(here))


def build_commit_content(
    tree: str, parent: str | None, name: str, email: str, seconds: int, message: bytes
) -> bytes:
    person = f"{name} <{email}> {seconds} +0000"
    header = f"tree {tree}\n"
    if parent is not None:
        header += f"parent {parent}\n"
    header += f"author {person}\ncommitter {person}\n\n"
    return header.encode("utf-8") + message


def is_writable_identity(name: str, email: str) -> bool:
    for part in (name, email):
        if not part or any(character in part for character in "<>\n\0"):
            return False
        for end in (part[0], part[-1]):
            if end in _TRIMMED or ord(end) <= 32:
                return False
    return True
