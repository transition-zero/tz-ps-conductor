"""Git-backed NetworkWarehouse adapter: one git repository per warehouse
root, one pair of ref namespaces per network
(refs/tz-ps-warehouse/networks/<project>/<name>/{current,versions/<id>}).

Git is the sole source of truth for content - every Protocol method reads
via git plumbing, never the on-disk mirror file. The mirror
(networks/<project>/<name>.json, written via atomic_write after each
successful commit) exists purely so "the same files as the JSON
warehouse" holds literally for human inspection; this adapter never reads
it back.

A new version can derive from any existing version, not just the current
one (see update()'s parent_version_id) - the old, bypassed tip stays
alive and enumerable via its own versions/<id> ref, so branching never
silently loses history.
"""

from __future__ import annotations

import logging
from pathlib import Path

from tz_ps_models import NetworkDiff, NetworkKey, NetworkModel, ProjectModel, VersionId, VersionInfo

from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._migration import migrate_if_needed
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    log_and_raise,
    project_name,
    project_name_from_segment,
    project_segment,
    validate_path_segment,
)
from tz_ps_datawarehouse.errors import (
    CurrentVersionCannotBeDeletedError,
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)

logger = logging.getLogger(__name__)


def _to_version_info(commit_sha: str, meta: _git.CommitMetadata) -> VersionInfo:
    return VersionInfo(
        version_id=VersionId(commit_sha),
        version_number=meta.version_number,
        title=meta.title,
        description=meta.description,
        created_at=meta.created_at,
        parent_version_id=VersionId(meta.parent_sha) if meta.parent_sha else None,
    )


class GitJSONNetworkWarehouse:
    def __init__(self, root: Path) -> None:
        _git.assert_git_installed()
        _git.ensure_repo(root)
        self._root = root
        self._mirror_root = root / "networks"
        migrate_if_needed(root)

    def _mirror_path_for(self, project: str, name: str) -> Path:
        return self._mirror_root / project / f"{name}.json"

    def _write_version(
        self,
        key: NetworkKey,
        network: NetworkModel,
        *,
        title: str,
        description: str,
        parent_sha: str | None,
    ) -> VersionInfo:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        content = network.model_dump_json(indent=2) + "\n"

        blob_sha = _git.hash_object(self._root, content.encode("utf-8"))
        tree_sha = _git.write_single_entry_tree(self._root, f"{name}.json", blob_sha)
        version_number = 1
        if parent_sha is not None:
            version_number = _git.read_commit_metadata(self._root, parent_sha).version_number + 1
        identity = _git.resolve_commit_identity(self._root)
        commit_sha = _git.commit_tree(
            self._root, tree_sha, parent_sha, title, description, version_number, identity
        )
        _git.update_ref(self._root, _git.network_version_ref(project, name, commit_sha), commit_sha)
        _git.update_ref(self._root, _git.network_current_ref(project, name), commit_sha)
        atomic_write(self._mirror_path_for(project, name), content)
        return _to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha))

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: the only public entry
        point for creating a network is ProjectWarehouse.add_network(),
        which validates the project exists before delegating here -
        mirrors JsonNetworkWarehouse._insert.
        """
        key = network.network_key
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        if _git.resolve_ref(self._root, _git.network_current_ref(project, name)) is not None:
            log_and_raise(logger, NetworkAlreadyExistsError(key))
        info = self._write_version(
            key, network, title=title, description=description, parent_sha=None
        )
        logger.info(
            "created network %r (project %r) version %d", key.name, key.project, info.version_number
        )
        return info

    def update(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None = None,
    ) -> VersionInfo:
        key = network.network_key
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        current_sha = _git.resolve_ref(self._root, _git.network_current_ref(project, name))
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        if parent_version_id is None:
            parent_sha = current_sha
        else:
            parent_sha = str(parent_version_id)
            version_ref = _git.network_version_ref(project, name, parent_sha)
            if _git.resolve_ref(self._root, version_ref) is None:
                log_and_raise(logger, UnknownVersionError(key, parent_version_id))
        info = self._write_version(
            key, network, title=title, description=description, parent_sha=parent_sha
        )
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def get(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkModel:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        current_sha = _git.resolve_ref(self._root, _git.network_current_ref(project, name))
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        commit_sha = current_sha
        if version_id is not None:
            commit_sha = str(version_id)
            version_ref = _git.network_version_ref(project, name, commit_sha)
            if _git.resolve_ref(self._root, version_ref) is None:
                log_and_raise(logger, UnknownVersionError(key, version_id))
        content = _git.read_blob_at_path(self._root, commit_sha, f"{name}.json")
        logger.debug("read network %r (project %r) version %s", key.name, key.project, commit_sha)
        return NetworkModel.model_validate_json(content)

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self.get(network.network_key, version_id=version_id)
        old_components = {c.component_key: c for c in stored.components}
        new_components = {c.component_key: c for c in network.components}
        added = tuple(c for key, c in new_components.items() if key not in old_components)
        removed = tuple(c for key, c in old_components.items() if key not in new_components)
        changed = tuple(
            (old_components[key], new_components[key])
            for key in old_components
            if key in new_components and old_components[key] != new_components[key]
        )
        logger.debug(
            "diffed network %r (project %r): %d added, %d removed, %d changed",
            network.network_key.name,
            network.network_key.project,
            len(added),
            len(removed),
            len(changed),
        )
        return NetworkDiff(
            framework_name_changed=stored.framework_name != network.framework_name,
            timesteps_changed=stored.timesteps != network.timesteps,
            added_components=added,
            removed_components=removed,
            changed_components=changed,
        )

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        if _git.resolve_ref(self._root, _git.network_current_ref(project, name)) is None:
            log_and_raise(logger, UnknownNetworkError(key))
        refs = _git.list_refs(self._root, _git.network_versions_prefix(project, name))
        infos = [
            _to_version_info(sha, _git.read_commit_metadata(self._root, sha)) for _, sha in refs
        ]
        infos.sort(key=lambda info: (info.created_at, info.version_number, str(info.version_id)))
        logger.debug(
            "read history for network %r (project %r): %d version(s)",
            key.name,
            key.project,
            len(infos),
        )
        return infos

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        current_sha = _git.resolve_ref(self._root, _git.network_current_ref(project, name))
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        target_sha = str(version_id)
        version_ref = _git.network_version_ref(project, name, target_sha)
        if _git.resolve_ref(self._root, version_ref) is None:
            log_and_raise(logger, UnknownVersionError(key, version_id))

        refs = _git.list_refs(self._root, _git.network_versions_prefix(project, name))
        if len(refs) == 1:
            log_and_raise(logger, LastVersionError(key, version_id))
        if current_sha == target_sha:
            log_and_raise(logger, CurrentVersionCannotBeDeletedError(key, version_id))
        derived_count = sum(
            1
            for _, sha in refs
            if sha != target_sha
            and _git.read_commit_metadata(self._root, sha).parent_sha == target_sha
        )
        if derived_count:
            log_and_raise(logger, VersionHasDerivedVersionsError(key, version_id, derived_count))

        _git.delete_ref(self._root, version_ref)
        logger.info(
            "deleted version %s of network %r (project %r)", target_sha, key.name, key.project
        )

    def delete(self, key: NetworkKey) -> None:
        project = project_segment(key.project)
        name = validate_path_segment(key.name, "name")
        current_ref = _git.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is None:
            log_and_raise(logger, UnknownNetworkError(key))
        for ref, _ in _git.list_refs(self._root, _git.network_versions_prefix(project, name)):
            _git.delete_ref(self._root, ref)
        _git.delete_ref(self._root, current_ref)
        self._mirror_path_for(project, name).unlink(missing_ok=True)
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def exists(self, key: NetworkKey) -> bool:
        try:
            project = project_segment(key.project)
            name = validate_path_segment(key.name, "name")
        except ValueError:
            return False
        found = _git.resolve_ref(self._root, _git.network_current_ref(project, name)) is not None
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        if project is None:
            keys = self._list_all()
            logger.debug("listed networks across all projects: %d found", len(keys))
            return keys
        name = project_name(project)
        keys = self._list_for_project(name)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys

    def _list_all(self) -> list[NetworkKey]:  # type: ignore[valid-type]
        refs = _git.list_refs(self._root, _git.network_ref_glob_prefix())
        return sorted(
            self._key_from_current_ref(ref) for ref, _ in refs if ref.endswith("/current")
        )

    def _list_for_project(self, name: str) -> list[NetworkKey]:  # type: ignore[valid-type]
        try:
            project = project_segment(name)
        except ValueError:
            return []
        prefix = f"{_git.network_ref_glob_prefix()}{project}/"
        refs = _git.list_refs(self._root, prefix)
        return sorted(
            self._key_from_current_ref(ref) for ref, _ in refs if ref.endswith("/current")
        )

    @staticmethod
    def _key_from_current_ref(ref: str) -> NetworkKey:
        # refs/tz-ps-warehouse/networks/<project>/<name>/current
        parts = ref.split("/")
        project_seg, name_seg = parts[-3], parts[-2]
        return NetworkKey(project=project_name_from_segment(project_seg), name=name_seg)
