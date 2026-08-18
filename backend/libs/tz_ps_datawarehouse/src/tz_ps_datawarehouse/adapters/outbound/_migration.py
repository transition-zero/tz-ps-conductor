"""One-time import of an existing JSON-warehouse directory into git, the
first time a GIT-configured warehouse is pointed at it.

Called from both GitJSONNetworkWarehouse's and GitJSONProjectWarehouse's
constructors, so whichever is constructed first must not leave the other's
files unmigrated.

Each record is checked and imported independently, and the completion
marker ref is written only once every one has succeeded: an interrupted
run therefore resumes on the next construction instead of being mistaken
for a finished one. Once the marker exists no file is read again, so a
write made through the JSON adapter afterwards stays invisible to git.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

from tz_ps_models import NetworkModel, ProjectModel, VersionId, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    encode_segment,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound._records import (
    MalformedTimestampError,
    StoredNetwork,
    dump_network_record,
    parse_network_record,
)
from tz_ps_datawarehouse.errors import CorruptRecordError

logger = logging.getLogger(__name__)

_GENERIC_PROJECT_TITLE = "Imported from existing warehouse"


def migrate_if_needed(root: Path) -> None:
    if _git.resolve_ref(root, _git.migration_marker_ref()) is not None:
        logger.debug("warehouse migration already complete; skipping")
        return
    network_files = _record_files(root / "networks", "*/*.json")
    project_files = _record_files(root / "projects", "*.json")
    if not network_files and not project_files:
        logger.debug("no pre-existing warehouse files to migrate")
        return
    _migrate_all(root, network_files, project_files)


def _record_files(directory: Path, pattern: str) -> list[Path]:
    return sorted(directory.glob(pattern)) if directory.is_dir() else []


def _migrate_all(root: Path, network_files: list[Path], project_files: list[Path]) -> None:
    logger.info(
        "migrating existing JSON warehouse at %s: %d network(s), %d project(s)",
        root,
        len(network_files),
        len(project_files),
    )
    for path in network_files:
        _migrate_network_file(root, path)
    for path in project_files:
        _migrate_project_file(root, path)
    _mark_migrated(root, len(network_files), len(project_files))


def _migrate_network_file(root: Path, path: Path) -> None:
    stored = _read_record(path)
    info, network = stored.version, stored.network
    key = network.network_key
    project, name = project_segment(key.project), encode_segment(key.name)
    if _git.resolve_ref(root, _git.network_current_ref(project, name)) is not None:
        logger.debug("network %r (project %r) is already imported", key.name, key.project)
        return
    commit_sha = _commit_network(root, name, info, network)
    _git.update_refs(
        root,
        [
            _git.RefUpdate(
                _git.network_version_ref(project, name, commit_sha), commit_sha, _git.UNBORN
            ),
            _git.RefUpdate(_git.network_current_ref(project, name), commit_sha, _git.UNBORN),
        ],
    )
    _rewrite_mirror(path, info, commit_sha, network, stored.created_at)
    logger.info("imported network %r (project %r)", key.name, key.project)


def _read_record(path: Path) -> StoredNetwork:
    """The names a lookup uses live in the body; the filename is a lossy slug."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    try:
        return parse_network_record(raw)
    except (KeyError, TypeError, MalformedTimestampError):
        log_and_raise(logger, CorruptRecordError(path))


def _commit_network(root: Path, name_segment: str, info: VersionInfo, network: NetworkModel) -> str:
    content = network.model_dump_json(indent=2) + "\n"
    tree_sha = _write_tree(root, f"{name_segment}.json", content)
    return _git.commit_tree(
        root,
        tree_sha,
        None,
        info.title,
        info.description,
        info.version_number,
        _git.resolve_commit_identity(root),
        author_date=info.created_at,
    )


def _rewrite_mirror(
    path: Path, info: VersionInfo, commit_sha: str, network: NetworkModel, created_at: datetime
) -> None:
    """Only the version identity changes: the commit now holds the version
    the pre-migration id named, and it has no ancestor in git."""
    migrated = info.model_copy(
        update={"version_id": VersionId(commit_sha), "parent_version_id": None}
    )
    atomic_write(path, dump_network_record(migrated, network, created_at))


def _migrate_project_file(root: Path, path: Path) -> None:
    project = ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))
    segment = project_segment(project.name)
    if _git.resolve_ref(root, _git.project_current_ref(segment)) is not None:
        logger.debug("project %r is already imported", project.name)
        return
    commit_sha = _commit_project(root, segment, project, path.stat().st_mtime)
    _git.update_ref(root, _git.project_current_ref(segment), commit_sha)
    logger.info("imported project %r", project.name)


def _commit_project(root: Path, segment: str, project: ProjectModel, mtime: float) -> str:
    content = project.model_dump_json(indent=2) + "\n"
    tree_sha = _write_tree(root, f"{segment}.json", content)
    return _git.commit_tree(
        root,
        tree_sha,
        None,
        _GENERIC_PROJECT_TITLE,
        "",
        1,
        _git.resolve_commit_identity(root),
        author_date=datetime.fromtimestamp(mtime, tz=UTC),
    )


def _write_tree(root: Path, entry_name: str, content: str) -> str:
    blob_sha = _git.hash_object(root, content.encode("utf-8"))
    return _git.write_single_entry_tree(root, entry_name, blob_sha)


def _mark_migrated(root: Path, network_count: int, project_count: int) -> None:
    note = f"migrated {network_count} network(s) and {project_count} project(s)\n"
    blob_sha = _git.hash_object(root, note.encode("utf-8"))
    _git.update_ref(root, _git.migration_marker_ref(), blob_sha)
