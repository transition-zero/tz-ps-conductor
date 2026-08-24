"""Git-backed NetworkWarehouse adapter: one git repository per warehouse
root, one pair of ref namespaces per network
(refs/tz-ps-warehouse/networks/<project>/<name>/{current,versions/<id>},
where each segment is _paths' one-way encoding of the name).

Git is the sole source of truth for content - every Protocol method reads
via git plumbing, never the on-disk mirror file. The mirror is the
JsonNetworkWarehouse record for the current network, at the path that
adapter would use, so a warehouse written here stays readable if git goes
away; it holds no older version and no version metadata at all (that lives
in the commit message and commit graph, which the mirror cannot represent),
and a write made through that adapter is invisible here.

A new version can derive from any existing version, not just the current
one (see update()'s parent_version_id) - the old, bypassed tip stays
alive and enumerable via its own versions/<id> ref, so branching never
silently loses history.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkVersion,
    ProjectModel,
    RunId,
    VersionId,
    VersionInfo,
)

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._diffing import diff_networks
from tz_ps_datawarehouse.adapters.outbound._paths import (
    NETWORK_FILE,
    NETWORKS_DIRECTORY,
    PROJECTS_DIRECTORY,
    atomic_write,
    encode_segment,
    project_name,
    project_segment,
    write_partitions,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    decode_partitions,
    encode_partitions,
    holds_a_partition,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.adapters.outbound.stored_network import StoredNetwork
from tz_ps_datawarehouse.errors import (
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.warehouse import NetworkWarehouse

SERIES_DIRECTORY = "series"
"""Where a version's parquet partitions sit inside its commit tree."""

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _Save:
    network: NetworkModel
    title: str
    description: str
    parent_sha: str | None

    expected_current_sha: str
    """What the network's current ref held when this save was prepared, or
    ``_git.UNBORN`` for a first version. The write is refused if it has moved."""

    authoring_run_id: str | None = None
    """The run that produced this version, or None when a person saved it."""

    moves_the_current_version: bool = True
    """False for a version a run authored: it is written off the version the run
    read, and the latest version stays whatever a person last saved."""


def _segments_for(key: NetworkKey) -> tuple[str, str]:
    return project_segment(key.project), encode_segment(key.name)


def _to_version_info(commit_sha: str, meta: _git.CommitMetadata) -> VersionInfo:
    return VersionInfo(
        version_id=VersionId(commit_sha),
        version_number=meta.version_number,
        title=meta.title,
        description=meta.description,
        created_at=meta.created_at,
        parent_version_id=VersionId(meta.parent_sha) if meta.parent_sha else None,
        authoring_run_id=RunId(meta.authoring_run_id) if meta.authoring_run_id else None,
        status=NetworkStatus(meta.status),
    )


class GitJSONNetworkWarehouse(NetworkWarehouse):
    def __init__(self, root: Path) -> None:
        _git.assert_git_installed()
        _git.ensure_repo(root)
        self._root = root
        # ensure_repo already migrates an existing JSON warehouse into git.
        self._mirror_root = root

    @classmethod
    def networks_ref(cls) -> str:
        return f"{_git.REF_ROOT}/networks/"

    @classmethod
    def network_project_ref(cls, project_segment: str, name_segment: str) -> str:
        return f"{cls.networks_ref()}{project_segment}/{name_segment}"

    @classmethod
    def network_current_ref(cls, project_segment: str, name_segment: str) -> str:
        return cls.network_project_ref(project_segment, name_segment) + "/current"

    @classmethod
    def network_versions_prefix(cls, project_segment: str, name_segment: str) -> str:
        return cls.network_project_ref(project_segment, name_segment) + "/versions/"

    @classmethod
    def network_version_ref(cls, project_segment: str, name_segment: str, version_id: str) -> str:
        return cls.network_project_ref(project_segment, name_segment) + f"/versions/{version_id}"

    def _mirror_path_for(self, project: str, name: str) -> Path:
        return (
            self._mirror_root
            / PROJECTS_DIRECTORY
            / project
            / NETWORKS_DIRECTORY
            / name
            / NETWORK_FILE
        )

    def _write_version(self, key: NetworkKey, save: _Save) -> VersionInfo:
        project, name = _segments_for(key)
        commit_sha = self._commit_network(name, save)
        self._point_refs_at(key, commit_sha, save)
        info = _to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha))
        if not save.moves_the_current_version:
            # The mirror is the current version's, and this one is not it.
            return info
        created_at = _git.root_commit_date(self._root, commit_sha)
        self._write_mirror(project, name, save.network, created_at)
        return info

    def _point_refs_at(self, key: NetworkKey, commit_sha: str, save: _Save) -> None:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        updates = [
            _git.RefUpdate(
                GitJSONNetworkWarehouse.network_version_ref(project, name, commit_sha),
                commit_sha,
                _git.UNBORN,
            )
        ]
        if save.moves_the_current_version:
            updates.append(_git.RefUpdate(current_ref, commit_sha, save.expected_current_sha))
        try:
            _git.update_refs(self._root, updates)
        except GitCommandError:
            self._reject_a_moved_tip(key, current_ref, save.expected_current_sha)
            raise

    def _reject_a_moved_tip(self, key: NetworkKey, current_ref: str, expected: str) -> None:
        """Read the ref back rather than parse git's message: what it holds now says
        which failure this was. Returning means git failed for its own reasons, and
        the caller rethrows.
        """
        found = _git.resolve_ref(self._root, current_ref) or _git.UNBORN
        if found == expected:
            return
        if expected == _git.UNBORN:
            # The caller asserted the network was absent and it is now present, so
            # another writer created it: a duplicate, not a lost update.
            log_and_raise(logger, NetworkAlreadyExistsError(key))
        log_and_raise(logger, VersionConflictError(key, VersionId(expected), VersionId(found)))

    def _commit_network(self, name_segment: str, save: _Save) -> str:
        split = split_long_series(save.network.model_dump(mode="json"))
        content = json.dumps(split.document, indent=2) + "\n"
        entries = {f"{name_segment}.json": _git.hash_object(self._root, content.encode("utf-8"))}
        for relative, payload in encode_partitions(split.rows).items():
            entries[f"{SERIES_DIRECTORY}/{relative}"] = _git.hash_object(self._root, payload)
        tree_sha = _git.write_tree(self._root, entries)
        version_number = 1
        if save.parent_sha is not None:
            meta = _git.read_commit_metadata(self._root, save.parent_sha)
            version_number = meta.version_number + 1
        return _git.commit_tree(
            self._root,
            tree_sha,
            save.parent_sha,
            save.title,
            save.description,
            version_number,
            authoring_run_id=save.authoring_run_id,
            status=save.network.status.value,
        )

    def _write_mirror(
        self,
        project: str,
        name: str,
        network: NetworkModel,
        created_at: datetime,
    ) -> None:
        record = StoredNetwork(network, created_at).dump()
        path = self._mirror_path_for(project, name)
        atomic_write(path, record.text)
        # The partitions too, or a switch back reads a document naming parquet files
        # that are not there and restores empty series rather than failing.
        write_partitions(path, record.partitions)

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: the only public entry
        point for creating a network is ProjectWarehouse.add_network(),
        which validates the project exists before delegating here -
        mirrors JsonNetworkWarehouse._insert.
        """
        key = network.network_key
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is not None:
            log_and_raise(logger, NetworkAlreadyExistsError(key))
        info = self._write_version(
            key,
            _Save(network, title, description, parent_sha=None, expected_current_sha=_git.UNBORN),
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
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        current_sha = _git.resolve_ref(self._root, current_ref)
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        if parent_version_id is None:
            parent_sha = current_sha
        else:
            parent_sha = str(parent_version_id)
            version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, parent_sha)
            if _git.resolve_ref(self._root, version_ref) is None:
                log_and_raise(logger, UnknownVersionError(key, parent_version_id))
        info = self._write_version(
            key, _Save(network, title, description, parent_sha, expected_current_sha=current_sha)
        )
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def add_authored_version(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        run_id: RunId,
        parent_version_id: VersionId,
    ) -> VersionInfo:
        key = network.network_key
        project, name = _segments_for(key)
        current_sha = _git.resolve_ref(self._root, GitJSONNetworkWarehouse.network_current_ref(project, name))
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        parent_sha = str(parent_version_id)
        if (
            _git.resolve_ref(self._root, GitJSONNetworkWarehouse.network_version_ref(project, name, parent_sha))
            is None
        ):
            log_and_raise(logger, UnknownVersionError(key, parent_version_id))
        info = self._write_version(
            key,
            _Save(
                network,
                title,
                description,
                parent_sha,
                expected_current_sha=current_sha,
                authoring_run_id=str(run_id),
                moves_the_current_version=False,
            ),
        )
        logger.info(
            "run %s authored version %d of network %r (project %r); current version unchanged",
            run_id,
            info.version_number,
            key.name,
            key.project,
        )
        return info

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        _, name = _segments_for(key)
        commit_sha = self._commit_for(key, version_id)
        logger.debug("read network %r (project %r) version %s", key.name, key.project, commit_sha)
        return NetworkVersion(
            network=self._network_at(name, commit_sha),
            version=_to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha)),
        )

    def _commit_for(self, key: NetworkKey, version_id: VersionId | None) -> str:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        current_sha = _git.resolve_ref(self._root, current_ref)
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        if version_id is None:
            return current_sha
        commit_sha = str(version_id)
        version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, commit_sha)
        if _git.resolve_ref(self._root, version_ref) is None:
            log_and_raise(logger, UnknownVersionError(key, version_id))
        return commit_sha

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self._network_for(network.network_key, version_id=version_id)
        return diff_networks(stored, network, log=logger)

    def _network_for(self, key: NetworkKey, *, version_id: VersionId | None) -> NetworkModel:
        """The stored model alone, so a diff pays nothing for commit metadata it drops."""
        _, name = _segments_for(key)
        return self._network_at(name, self._commit_for(key, version_id))

    def get_record(self, key: NetworkKey) -> NetworkRecord:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        current_sha = _git.resolve_ref(self._root, current_ref)
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        record = self._record_at(name, current_sha)
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record

    def _network_at(self, name_segment: str, commit_sha: str) -> NetworkModel:
        """The segments in a ref are one-way, so names come from the stored network."""
        content = _git.read_blob_at_path(self._root, commit_sha, f"{name_segment}.json")
        stored = json.loads(content)
        document = restore_long_series(
            stored, decode_partitions(self._partitions_at(commit_sha, stored))
        )
        return NetworkModel.model_validate(document)

    def _partitions_at(self, commit_sha: str, document: dict[str, Any]) -> dict[str, bytes]:
        """Whatever this commit holds under the series directory.

        The document is asked first, so a version whose series are all inline — which is
        every version written before parquet, and most since — costs no extra git call.
        """
        if not holds_a_partition(document):
            return {}
        return {
            path[len(SERIES_DIRECTORY) + 1 :]: _git.read_blob_at_path(self._root, commit_sha, path)
            for path in _git.list_paths_under(self._root, commit_sha, SERIES_DIRECTORY)
        }

    def _record_at(self, name_segment: str, commit_sha: str) -> NetworkRecord:
        network = self._network_at(name_segment, commit_sha)
        return NetworkRecord(
            key=network.network_key,
            framework_name=network.framework_name,
            created_at=_git.root_commit_date(self._root, commit_sha),
            current_version=_to_version_info(
                commit_sha, _git.read_commit_metadata(self._root, commit_sha)
            ),
        )

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is None:
            log_and_raise(logger, UnknownNetworkError(key))

        versions_prefix = GitJSONNetworkWarehouse.network_versions_prefix(project, name)
        refs = _git.list_refs(self._root, versions_prefix)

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
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        current_sha = _git.resolve_ref(self._root, current_ref)
        if current_sha is None:
            log_and_raise(logger, UnknownNetworkError(key))
        target_sha = str(version_id)
        version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, target_sha)
        if _git.resolve_ref(self._root, version_ref) is None:
            log_and_raise(logger, UnknownVersionError(key, version_id))

        refs = _git.list_refs(
            self._root, GitJSONNetworkWarehouse.network_versions_prefix(project, name)
        )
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

        _git.delete_refs(self._root, [version_ref])
        logger.info(
            "deleted version %s of network %r (project %r)", target_sha, key.name, key.project
        )

    def delete(self, key: NetworkKey) -> None:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is None:
            log_and_raise(logger, UnknownNetworkError(key))
        version_refs = _git.list_refs(
            self._root, GitJSONNetworkWarehouse.network_versions_prefix(project, name)
        )
        _git.delete_refs(self._root, [*(ref for ref, _ in version_refs), current_ref])
        self._mirror_path_for(project, name).unlink(missing_ok=True)
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def exists(self, key: NetworkKey) -> bool:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        found = _git.resolve_ref(self._root, current_ref) is not None
        logger.debug("exists check for network %r (project %r): %s", key.name, key.project, found)
        return found

    def _current_tips_under(self, name: str | None) -> list[tuple[str, str]]:
        prefix = (
            GitJSONNetworkWarehouse.networks_ref()
            if name is None
            else f"{GitJSONNetworkWarehouse.networks_ref()}{project_segment(name)}/"
        )
        refs = _git.list_refs(self._root, prefix)
        return [(ref.split("/")[-2], sha) for ref, sha in refs if ref.endswith("/current")]

    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        name = None if project is None else project_name(project)
        tips = self._current_tips_under(name)
        records = sorted(
            (self._record_at(segment, sha) for segment, sha in tips),
            key=lambda record: record.key,
        )
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        """One blob read per network: a record's creation time and version metadata cost
        three more git calls each, and none of them survive into a key."""
        name = None if project is None else project_name(project)
        tips = self._current_tips_under(name)
        keys = sorted(self._network_at(segment, sha).network_key for segment, sha in tips)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
