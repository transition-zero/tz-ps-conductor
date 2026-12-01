"""The project-record checks a network adapter needs to guard a create, in a module
that imports neither adapter.

``ProjectWarehouse.delete`` checks for remaining networks under the project record's
lock, so a create must hold that same lock across its existence check and its write
or a network lands under a project that has just been removed. ``project_lock`` is
therefore shared by both backends: the git adapter's project lock *is* this path's
lock, taken through ``_json_mirror.ProjectMirror.held``.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_project_record_path,
    encode_project_segment,
    record_lock,
    record_lock_if_present,
)


def build_projects_ref() -> str:
    return f"{_git.REF_ROOT}/projects/"


def build_project_current_ref(name_segment: str) -> str:
    return f"{build_projects_ref()}{name_segment}/current"


def has_json_project(root: Path, name: str) -> bool:
    with record_lock_if_present(build_project_record_path(root, name)) as found:
        return found


def has_git_project(refs: _git.RefSnapshot, name: str) -> bool:
    """``refs`` must hold ``build_project_current_ref`` of ``name``."""
    return refs.find(build_project_current_ref(encode_project_segment(name))) is not None


def has_git_project_record(root: Path, name: str) -> bool:
    """Git's own ref, which ``GitJsonProjectWarehouse.exists`` reads too, so a workflow
    write and a network write accept the same projects. The mirror record can be absent
    until a build of the adapter reconciles it."""
    ref = build_project_current_ref(encode_project_segment(name))
    return _git.find_ref_sha(root, ref) is not None


@contextmanager
def project_lock(root: Path, name: str) -> Iterator[None]:
    with record_lock(build_project_record_path(root, name)):
        yield
