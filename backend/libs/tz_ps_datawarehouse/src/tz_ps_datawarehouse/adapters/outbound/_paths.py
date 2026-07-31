"""Filesystem-path helpers shared by the JSON warehouse adapters.

Project and network names become path segments, so a raw string passed
straight to a Protocol method (``get``, ``exists``, ...) - one that never
went through a NamedModel's own validation - must be checked before it
reaches the filesystem: a name of ``".."`` or one embedding a path
separator could otherwise escape the warehouse root.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import NoReturn

from tz_ps_models import ProjectModel

logger = logging.getLogger(__name__)

_FORBIDDEN_SEGMENTS = frozenset({"", ".", ".."})

_FORBIDDEN_CHARACTERS = frozenset('/\\:<>"|?*') | frozenset(chr(code) for code in range(32))

_FORBIDDEN_SUFFIXES = (".", " ")
"""Windows silently strips these, so "foo." and "foo" would be the same file."""

_RESERVED_DEVICE_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{digit}" for digit in "123456789"}
    | {f"LPT{digit}" for digit in "123456789"}
)
"""Windows resolves these to devices rather than files, whatever the extension."""

_locks_guard = threading.Lock()
_write_locks: dict[Path, threading.Lock] = {}

_UNASSIGNED_PROJECT_SEGMENT = "__unassigned__"
"""The on-disk segment for the reserved "" (unassigned) project: an empty
string can't be a real path component, so this fixed name stands in for it.
"""


def log_and_raise(target_logger: logging.Logger, exc: Exception) -> NoReturn:
    """Log ``exc`` at WARNING on ``target_logger``, then raise it.

    Every domain error the JSON adapters raise goes through this, so
    warehouse "activity" logging can't drift out of sync with what
    actually raises - a new raise site must route through here to get its
    log record for free.
    """
    target_logger.warning("%s", exc)
    raise exc


def project_name(project: str | ProjectModel) -> str:
    """The project name, whether given as a str or a ProjectModel."""
    if isinstance(project, str):
        return project
    if isinstance(project, ProjectModel):
        return project.name
    raise TypeError(f"project must be a str or ProjectModel, not {type(project)}")


def validate_path_segment(value: str, label: str) -> str:
    """Reject a name that isn't safe to use as a single path segment.

    Raises ValueError for anything that could traverse or escape the
    warehouse root (empty, ``.``/``..``, or containing a path separator) and
    for anything Windows would resolve to a different file or to a device.
    The Windows rules apply on every platform, so a name accepted by one
    warehouse is accepted by all of them.
    """
    if _is_unsafe_segment(value):
        raise ValueError(f"{label} {value!r} is not a valid path segment")
    return value


def _is_unsafe_segment(value: str) -> bool:
    return (
        value in _FORBIDDEN_SEGMENTS
        or bool(_FORBIDDEN_CHARACTERS.intersection(value))
        or value.endswith(_FORBIDDEN_SUFFIXES)
        or value.split(".")[0].upper() in _RESERVED_DEVICE_NAMES
    )


def exists_with_exact_case(path: Path, *, below: Path) -> bool:
    """``path.exists()``, but case-sensitive for every segment below ``below``.

    A case-insensitive filesystem (NTFS, APFS) resolves ``acme.json`` to a
    stored ``Acme.json``, which would make every lookup behave differently
    from Linux.
    """
    if not path.exists():
        return False
    return all(_is_stored_under_its_own_name(part) for part in _parts_below(path, below))


def has_case_insensitive_clash(path: Path) -> bool:
    """Whether a sibling of ``path`` already exists differing only in case.

    Names are case-sensitive, but a case-insensitive filesystem cannot hold
    both spellings, so creating the second one would overwrite the first.
    """
    if not path.parent.is_dir():
        return False
    lowered = path.name.lower()
    return any(
        sibling.name != path.name and sibling.name.lower() == lowered
        for sibling in path.parent.iterdir()
    )


def _parts_below(path: Path, below: Path) -> list[Path]:
    """``path`` and each of its ancestors down to (excluding) ``below``."""
    parts = path.relative_to(below).parts
    return [below.joinpath(*parts[: depth + 1]) for depth in range(len(parts))]


def _is_stored_under_its_own_name(path: Path) -> bool:
    return any(sibling.name == path.name for sibling in path.parent.iterdir())


def project_segment(name: str) -> str:
    """The on-disk path segment for a project name.

    "" is the reserved "unassigned" project - always a valid segment,
    mapped to a fixed internal name. Every other name goes through the
    normal path-safety check, and the reserved segment itself is refused
    as a real project name to avoid an on-disk collision with it.
    """
    if name == "":
        return _UNASSIGNED_PROJECT_SEGMENT
    if name == _UNASSIGNED_PROJECT_SEGMENT:
        raise ValueError(f"project name {name!r} is reserved")
    return validate_path_segment(name, "project")


def project_name_from_segment(segment: str) -> str:
    """The reverse of ``project_segment``: an on-disk directory/file name
    back to its logical project name. The reserved segment maps back to
    "" - a directory name read straight off disk must never leak the
    reserved segment into a NetworkKey/ProjectModel-facing name.
    """
    if segment == _UNASSIGNED_PROJECT_SEGMENT:
        return ""
    return segment


def _lock_for(path: Path) -> threading.Lock:
    """The lock guarding writes to ``path``, creating one on first use.

    Keyed by the resolved (absolute, symlink-free) path, so two different
    string/relative spellings of the same file share one lock.
    """
    resolved = path.resolve()
    with _locks_guard:
        lock = _write_locks.get(resolved)
        if lock is None:
            lock = threading.Lock()
            _write_locks[resolved] = lock
        return lock


def atomic_write(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` atomically: a sibling temp file, then a rename.

    Guards against a crash mid-write leaving a truncated/corrupt JSON file
    behind - `Path.replace` is an atomic rename on POSIX and Windows.

    Thread-safe within this process: a per-path lock serializes writes to
    the same path (they share a fixed temp filename, so two threads writing
    it concurrently could otherwise corrupt each other's temp file) while
    writes to different paths proceed independently. Not safe across
    separate OS processes - there's no cross-process file lock here, so two
    processes writing the same path concurrently can still race (last
    rename wins).
    """
    with _lock_for(path):
        logger.debug("acquired write lock for %s", path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(path.name + ".tmp")
        # newline="\n" or Windows would store CRLF, making the same warehouse
        # byte-different across platforms.
        tmp_path.write_text(text, encoding="utf-8", newline="\n")
        tmp_path.replace(path)
        logger.debug("wrote %s (%d bytes)", path, len(text.encode("utf-8")))
