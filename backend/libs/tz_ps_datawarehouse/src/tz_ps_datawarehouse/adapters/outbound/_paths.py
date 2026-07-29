"""Filesystem-path helpers shared by the JSON warehouse adapters.

Project and network names become path segments, so a raw string passed
straight to a Protocol method (``get``, ``exists``, ...) - one that never
went through a NamedModel's own validation - must be checked before it
reaches the filesystem: a name of ``".."`` or one embedding a path
separator could otherwise escape the warehouse root.
"""

from __future__ import annotations

import threading
from pathlib import Path

from tz_ps_models import ProjectModel

_FORBIDDEN_SEGMENTS = frozenset({"", ".", ".."})

_write_lock = threading.Lock()

_UNASSIGNED_PROJECT_SEGMENT = "__unassigned__"
"""The on-disk segment for the reserved "" (unassigned) project: an empty
string can't be a real path component, so this fixed name stands in for it.
"""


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
    warehouse root: empty, ``.``/``..``, or containing a path separator.
    """
    if value in _FORBIDDEN_SEGMENTS or "/" in value or "\\" in value or "\x00" in value:
        raise ValueError(f"{label} {value!r} is not a valid path segment")
    return value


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


def atomic_write(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` atomically: a sibling temp file, then a rename.

    Guards against a crash mid-write leaving a truncated/corrupt JSON file
    behind - `Path.replace` is an atomic rename on POSIX and Windows.

    Thread-safe within this process: a module-level lock serializes every
    call, so two threads writing the same path can't corrupt each other's
    temp file (they share a fixed temp filename). Not safe across separate
    OS processes - there's no cross-process file lock here, so two
    processes writing the same path concurrently can still race (last
    rename wins).
    """
    with _write_lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(path.name + ".tmp")
        tmp_path.write_text(text, encoding="utf-8")
        tmp_path.replace(path)
