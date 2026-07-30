"""One-time import of an existing JSON-warehouse directory into git, the
first time a GIT-configured warehouse is pointed at it.

Called from both GitJSONNetworkWarehouse's and GitJSONProjectWarehouse's
constructors. Guarded by "no refs/tz-ps-warehouse/* ref exists yet" rather
than "was `git init` just run": both warehouse classes call this on
construction, and whichever one is constructed first must not leave the
other's files unmigrated.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._paths import atomic_write, project_name_from_segment

logger = logging.getLogger(__name__)

_GENERIC_PROJECT_TITLE = "Imported from existing warehouse"


def migrate_if_needed(root: Path) -> None:
    if _git.list_refs(root, "refs/tz-ps-warehouse/"):
        logger.debug("warehouse already has version refs; skipping migration")
        return

    networks_root = root / "networks"
    projects_root = root / "projects"
    network_files = sorted(networks_root.glob("*/*.json")) if networks_root.is_dir() else []
    project_files = sorted(projects_root.glob("*.json")) if projects_root.is_dir() else []
    if not network_files and not project_files:
        logger.debug("no pre-existing warehouse files to migrate")
        return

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


def _migrate_network_file(root: Path, path: Path) -> None:
    project_segment = path.parent.name
    name = path.stem
    raw = json.loads(path.read_text(encoding="utf-8"))
    version = raw["version"]
    network = raw["network"]
    content = json.dumps(network, indent=2) + "\n"

    blob_sha = _git.hash_object(root, content.encode("utf-8"))
    tree_sha = _git.write_single_entry_tree(root, f"{name}.json", blob_sha)
    identity = _git.resolve_commit_identity(root)
    created_at = datetime.fromisoformat(version["created_at"])
    commit_sha = _git.commit_tree(
        root,
        tree_sha,
        None,
        version["title"],
        version.get("description", ""),
        version["version_number"],
        identity,
        author_date=created_at,
    )
    _git.update_ref(root, _git.network_version_ref(project_segment, name, commit_sha), commit_sha)
    _git.update_ref(root, _git.network_current_ref(project_segment, name), commit_sha)
    atomic_write(path, content)
    logger.info(
        "imported network %r (project %r)", name, project_name_from_segment(project_segment)
    )


def _migrate_project_file(root: Path, path: Path) -> None:
    name = path.stem
    content = path.read_text(encoding="utf-8")
    blob_sha = _git.hash_object(root, content.encode("utf-8"))
    tree_sha = _git.write_single_entry_tree(root, f"{name}.json", blob_sha)
    identity = _git.resolve_commit_identity(root)
    author_date = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
    commit_sha = _git.commit_tree(
        root, tree_sha, None, _GENERIC_PROJECT_TITLE, "", 1, identity, author_date=author_date
    )
    _git.update_ref(root, _git.project_current_ref(name), commit_sha)
    logger.info("imported project %r", name)
