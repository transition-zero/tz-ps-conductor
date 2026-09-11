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

from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._paths import (
    project_record,
    project_segment,
    record_lock,
    record_lock_if_present,
)


def projects_ref() -> str:
    return f"{_git.REF_ROOT}/projects/"


def project_current_ref(name_segment: str) -> str:
    return f"{projects_ref()}{name_segment}/current"


def json_project_exists(root: Path, name: str) -> bool:
    if name == "":
        return True
    with record_lock_if_present(project_record(root, name)) as found:
        return found


def git_project_exists(root: Path, name: str) -> bool:
    if name == "":
        return True
    return _git.resolve_ref(root, project_current_ref(project_segment(name))) is not None


@contextmanager
def project_lock(root: Path, name: str) -> Iterator[None]:
    with record_lock(project_record(root, name)):
        yield
