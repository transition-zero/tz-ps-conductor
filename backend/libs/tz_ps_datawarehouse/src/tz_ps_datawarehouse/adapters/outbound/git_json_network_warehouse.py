"""Git-backed NetworkWarehouse adapter: one git repository per warehouse
root, one pair of ref namespaces per network
(refs/tz-ps-warehouse/networks/<project>/<name>/{current,versions/<id>},
where each segment is _paths' one-way encoding of the name).

Git is the sole source of truth for content - every Protocol method reads
via git plumbing. Every write that moves current also publishes it through
``_json_mirror.NetworkMirror`` into the same layout JsonNetworkWarehouse reads, so a
network is readable there with no separate step; a write that does not move current -
a run's version whose solve did not succeed, or one a person's save overtook - publishes
nothing. Version metadata (title, description, parent) still lives only in the commit
message and commit graph - the mirror carries none of it.

Construction reconciles the mirror in both directions: ``_git.ensure_repo`` imports a
record written under NON_VERSIONED, and ``_reconcile_a_missing_mirror`` below settles
one git holds that has no mirror record at all.

A new version can derive from any existing version, not just the current
one (see update()'s parent_version_id) - the old, bypassed tip stays
alive and enumerable via its own versions/<id> ref, so branching never
silently loses history.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NamedTuple

from pydantic import ValidationError
from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkMetadata,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkSummary,
    NetworkVersion,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._diffing import diff_networks
from tz_ps_datawarehouse.adapters.outbound._json_mirror import NetworkMirror
from tz_ps_datawarehouse.adapters.outbound._paths import (
    PROJECTS_DIRECTORY,
    encode_segment,
    network_directory_at,
    network_record_at,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound._project_gate import git_project_exists, project_lock
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    HandoverReader,
    add_handover_series,
    split_long_series,
)
from tz_ps_datawarehouse.adapters.outbound.stored_network import summary_of
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    NetworkWarehouse,
    build_network_as_written,
    select_versions,
    validate_run_facts,
)

logger = logging.getLogger(__name__)

_AWAITS_THE_GIT_HANDOVER = (
    "the git adapter reads and writes a handover at stack position 5 of issue #208"
)


@dataclass(frozen=True)
class _TipGuard:
    """The current ref this save moves, and what it must still hold to be allowed to."""

    ref: str
    expected: str
    """The sha the ref held when the save was prepared, or ``_git.UNBORN`` for a first
    version."""

    required: bool = True
    """Whether losing the race is a fault. True for a person's save, which raises
    VersionConflictError. False for a run's, where someone saving while the solve ran is
    ordinary: the version is still written, it simply does not advance."""


@dataclass(frozen=True)
class _Save:
    network: NetworkModel
    title: str
    description: str
    parent_sha: str | None

    current: _TipGuard | None
    """The tip update this save makes, or None for one that makes none: a run's version
    whose solve did not succeed, which is written off the version the run read while the
    latest version stays whatever a person last saved."""

    authoring_run_id: str | None = None
    """The run that produced this version, or None when a person saved it."""

    attempt_id: str | None = None
    """The attempt that produced this version, which is what the replay ref names."""

    handover: HandoverReader | None = None
    """The parquet a solve wrote, which this version copies into its own layout."""


class _Written(NamedTuple):
    info: VersionInfo

    advanced: bool
    """Whether the current ref ended up pointing at this version."""


def _segments_for(key: NetworkKey) -> tuple[str, str]:
    return project_segment(key.project), encode_segment(key.name)


def _attempt_ref(attempt_id: str) -> str:
    """The ref naming the version one attempt authored. Written in the same transaction
    as the version ref, so a replayed publish finds it in one call instead of scanning
    every version.

    Keyed by the attempt rather than by the run: a retry is a second attempt at the same
    run, and it must be able to author the version its predecessor failed to.

    The id is encoded like every other name a ref carries, so no id can be illegal.
    """
    prefix = GitJSONNetworkWarehouse.attempt_refs_prefix()
    return f"{prefix}{encode_segment(attempt_id)}"


def _to_version_info(commit_sha: str, meta: _git.CommitMetadata) -> VersionInfo:
    return VersionInfo(
        version_id=VersionId(commit_sha),
        version_number=meta.version_number,
        title=meta.title,
        description=meta.description,
        created_at=meta.created_at,
        parent_version_id=VersionId(meta.parent_sha) if meta.parent_sha else None,
        authoring_run_id=meta.authoring_run_id if meta.authoring_run_id else None,
        status=NetworkStatus(meta.status),
    )


class GitJSONNetworkWarehouse(NetworkWarehouse):
    def __init__(
        self,
        root: Path,
        max_inline_length: int | None = None,
        limits: DuckdbLimits | None = None,
    ) -> None:
        _git.assert_git_installed()
        _git.ensure_repo(root)
        self._root = root
        self._max_inline_length = max_inline_length
        self._limits = limits or DuckdbLimits.under(root)
        self._mirror = NetworkMirror(root, max_inline_length, self._limits)
        self._reconcile_a_missing_mirror()

    def _reconcile_a_missing_mirror(self) -> None:
        """The other direction of ``_git.ensure_repo``'s scan, which asks only whether
        the mirror has an edit to import: this asks whether the mirror holds what git
        holds at all, and repairs it when it does not.

        Three cases, and the publish marker is what separates them.

        No mirror record and **a marker**: it was deleted under NON_VERSIONED while
        git was not looking, so the delete is carried into git - the same
        newest-edit-wins rule an out-of-band edit gets. Without it the record is
        resurrected on the next construction.

        No mirror record and **no marker**: it was never mirrored, which is every
        record in a root written before the mirror existed, and also a fresh
        ``_insert`` whose mirror write failed. Its current version is published now;
        without that it stays invisible to NON_VERSIONED until some later write
        happens to touch it.

        A mirror record whose **marker names a version that is no longer current**:
        a publish that never completed - git moved on and the mirror did not. The
        current version is published over it. The forward scan cannot see this at
        all, because the mirror file it would compare is untouched.

        Runs here rather than in ``ensure_repo`` because publishing a mirror needs
        this adapter's own inline-length and DuckDB limits, which the record would
        otherwise be split differently by than every later write to it.
        """
        held_refs = _git.network_refs(self._root)
        mirror_root = self._root / PROJECTS_DIRECTORY
        # Logged for the whole pass, but nothing is decided from it - see the
        # per-record check below. A root that has never been mirrored looks exactly
        # like one whose volume is gone, so this is operator signal, not a rule.
        if held_refs and not mirror_root.is_dir():
            logger.error(
                "the NON_VERSIONED mirror root %s is unavailable; keeping every git network "
                "record that was mirrored before rather than reading its absence as a deletion",
                mirror_root,
            )
        markers = _git.published_mirror_markers(self._root, list(held_refs.items()))
        for (project, name), refs in held_refs.items():
            if refs.current is None:
                continue
            held = network_record_at(self._root, project, name).exists()
            marker = markers.get((project, name))
            if held and (marker is None or marker.commit_sha == refs.current):
                continue
            if (
                not held
                and marker is not None
                and not network_directory_at(self._root, project, name).is_dir()
            ):
                # This record's own directory, not the shared mirror root: a JSON
                # delete unlinks the document and leaves that directory (it only
                # discards the series beside it), so its absence means the tree went
                # rather than the record. Per-record because the root is not a stable
                # signal - publishing any *other* record recreates it, so the project
                # pass would then read a tree the network pass had just rebuilt as
                # proof that a project it was protecting had been deleted.
                #
                # Decided before the lock, not inside it, for that same reason:
                # `record_lock` creates the record's parent directory.
                continue
            key = self._metadata_at(name, refs.current).network_key
            with self._mirror.held(key):
                # Rechecked under the lock, as everything acting on this decision is:
                # the listing above is older than the lock, so a live write may have
                # published the mirror, or a delete removed the record, in between.
                if not self.exists(key):
                    continue
                if network_record_at(self._root, project, name).exists() != held:
                    continue
                if held or marker is None:
                    self._publish_the_current_version(key, project, name)
                else:
                    logger.info(
                        "network %r (project %r) was deleted where NON_VERSIONED reads it; "
                        "carrying that deletion into git",
                        key.name,
                        key.project,
                    )
                    self.delete(key)

    def _publish_the_current_version(self, key: NetworkKey, project: str, name: str) -> None:
        version = self.get_version(key)
        commit_sha = str(version.version.version_id)
        mtime_ns = self._mirror.put(
            version.network, created_at=_git.root_commit_date(self._root, commit_sha)
        )
        _git.record_mirror_publish(
            self._root, _git.network_mirror_ref(project, name), mtime_ns, commit_sha
        )
        logger.info(
            "published network %r (project %r) where NON_VERSIONED reads it", key.name, key.project
        )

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

    @classmethod
    def attempt_refs_prefix(cls) -> str:
        return f"{_git.REF_ROOT}/attempts/"

    def _write_version(self, key: NetworkKey, save: _Save) -> _Written:
        project, name = _segments_for(key)
        commit_sha = self._commit_network(name, save)
        # Held across the ref transaction and the mirror write so the two move together,
        # and so a run's refs cannot land after a delete removed every ref it found.
        with self._mirror.held(key):
            self._validate_what_this_builds_on(key, save)
            advanced = self._point_refs_at(key, commit_sha, save)
            if advanced:
                # What git stored, not ``save.network``: a solve's per-timestep series
                # reach the document through ``add_handover_series`` and never the caller's
                # model, so mirroring what was passed in publishes a success with no
                # outputs. Reads git alone, so it is safe under the mirror lock.
                mtime_ns = self._mirror.put(
                    self._network_at(name, commit_sha),
                    created_at=_git.root_commit_date(self._root, commit_sha),
                )
                _git.record_mirror_publish(
                    self._root, _git.network_mirror_ref(project, name), mtime_ns, commit_sha
                )
        return _Written(
            _to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha)),
            advanced,
        )

    def _validate_what_this_builds_on(self, key: NetworkKey, save: _Save) -> None:
        """The record and the parent version this save derives from, rechecked under the
        lock: both were resolved before it was taken, and a delete landing in between
        would otherwise publish a version whose parent no ref names.

        A record that went entirely is already answered - a run's write by
        NetworkNotFoundError here, a person's by the tip guard, whose expected sha the
        vanished current ref can no longer hold - so only the parent is left to settle,
        and only while the record is still there.
        """
        if not self.exists(key):
            if save.authoring_run_id is not None:
                log_and_raise(logger, NetworkNotFoundError(key))
            return
        if save.parent_sha is not None:
            self._version_sha_of(key, VersionId(save.parent_sha))

    def _point_refs_at(self, key: NetworkKey, commit_sha: str, save: _Save) -> bool:
        """Whether the current ref now points at this version."""
        try:
            _git.update_refs(self._root, self._ref_updates_for(key, commit_sha, save))
        except GitCommandError:
            guard = save.current
            if guard is not None and not guard.required and self._tip_moved(guard):
                # Someone saved while the solve ran. The results are still a version;
                # they just do not become the current one.
                _git.update_refs(
                    self._root, self._ref_updates_for(key, commit_sha, save, advance=False)
                )
                return False
            if guard is not None:
                self._validate_unmoved_tip(key, guard)
            raise
        return save.current is not None

    def _ref_updates_for(
        self, key: NetworkKey, commit_sha: str, save: _Save, *, advance: bool = True
    ) -> list[_git.RefUpdate]:
        project, name = _segments_for(key)
        updates = [
            _git.RefUpdate(
                GitJSONNetworkWarehouse.network_version_ref(project, name, commit_sha),
                commit_sha,
                _git.UNBORN,
            )
        ]
        if save.attempt_id is not None:
            updates.append(_git.RefUpdate(_attempt_ref(save.attempt_id), commit_sha, _git.UNBORN))
        if save.current is not None and advance:
            updates.append(_git.RefUpdate(save.current.ref, commit_sha, save.current.expected))
        return updates

    def _tip_moved(self, guard: _TipGuard) -> bool:
        return (_git.resolve_ref(self._root, guard.ref) or _git.UNBORN) != guard.expected

    def _validate_unmoved_tip(self, key: NetworkKey, guard: _TipGuard) -> None:
        """Read the ref back rather than parse git's message: what it holds now says
        which failure this was. Returning means git failed for its own reasons, and
        the caller rethrows.
        """
        found = _git.resolve_ref(self._root, guard.ref) or _git.UNBORN
        expected = guard.expected
        if found == expected:
            return
        if expected == _git.UNBORN:
            # The caller asserted the network was absent and it is now present, so
            # another writer created it: a duplicate, not a lost update.
            log_and_raise(logger, NetworkAlreadyExistsError(key))
        log_and_raise(logger, VersionConflictError(key, VersionId(expected), VersionId(found)))

    def _commit_network(self, name_segment: str, save: _Save) -> str:
        return _git.commit_tree(
            self._root,
            self._tree_for(name_segment, save),
            save.parent_sha,
            save.title,
            save.description,
            self._version_number_after(save.parent_sha),
            authoring_run_id=save.authoring_run_id,
            status=save.network.status.value,
            authoring_attempt_id=save.attempt_id,
        )

    def _tree_for(self, name_segment: str, save: _Save) -> str:
        split = add_handover_series(
            split_long_series(save.network.model_dump(mode="json"), self._max_inline_length),
            save.handover,
        )
        return _git.write_network_tree(self._root, name_segment, split, self._limits)

    def _version_number_after(self, parent_sha: str | None) -> int:
        if parent_sha is None:
            return 1
        return _git.read_commit_metadata(self._root, parent_sha).version_number + 1

    def add(self, network: NetworkModel, title: str, *, description: str = "") -> VersionInfo:
        with project_lock(self._root, network.project_name):
            if not git_project_exists(self._root, network.project_name):
                log_and_raise(logger, ProjectNotFoundError(network.project_name))
            return self._insert(network, title=title, description=description)

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: `add()` validates the
        project exists before delegating here - mirrors
        JsonNetworkWarehouse._insert.
        """
        key = network.network_key
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is not None:
            log_and_raise(logger, NetworkAlreadyExistsError(key))
        info = self._write_version(
            key,
            _Save(
                network,
                title,
                description,
                parent_sha=None,
                current=_TipGuard(current_ref, _git.UNBORN),
            ),
        ).info
        logger.info(
            "created network %r (project %r) version %d", key.name, key.project, info.version_number
        )
        return info

    def update(
        self,
        key: NetworkKey,
        content: NetworkModel | NetworkHandover | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        authored_by: RunAttempt | None = None,
    ) -> VersionInfo:
        validate_run_facts(content, status, parent_version_id, authored_by)
        if not isinstance(content, NetworkModel):
            raise NotImplementedError(_AWAITS_THE_GIT_HANDOVER)
        network = build_network_as_written(key, content, status)
        if authored_by is None:
            return self._appended_by_a_person(key, network, title, description, parent_version_id)
        return self._appended_by_a_run(
            key, network, title, description, parent_version_id, authored_by
        )

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, *, version_id: VersionId
    ) -> None:
        raise NotImplementedError(_AWAITS_THE_GIT_HANDOVER)

    def _appended_by_a_person(
        self,
        key: NetworkKey,
        network: NetworkModel,
        title: str,
        description: str,
        parent_version_id: VersionId,
    ) -> VersionInfo:
        guard = self._tip_guard_for(key)
        if parent_version_id == VersionId.LATEST:
            parent_sha = guard.expected
        else:
            parent_sha = self._version_sha_of(key, parent_version_id)
        info = self._write_version(
            key, _Save(network, title, description, parent_sha, current=guard)
        ).info
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def _appended_by_a_run(
        self,
        key: NetworkKey,
        network: NetworkModel,
        title: str,
        description: str,
        parent_version_id: VersionId,
        authored_by: RunAttempt,
    ) -> VersionInfo:
        if not self.exists(key):
            log_and_raise(logger, NetworkNotFoundError(key))
        written = self._version_this_attempt_wrote(authored_by.attempt_id)
        if written is not None:
            logger.info(
                "attempt %s already authored a version; writing nothing", authored_by.attempt_id
            )
            return written
        parent_sha = self._version_sha_of(key, parent_version_id)
        project, name = _segments_for(key)
        advance = (
            _TipGuard(
                GitJSONNetworkWarehouse.network_current_ref(project, name),
                parent_sha,
                required=False,
            )
            if network.status is NetworkStatus.SUCCEEDED
            else None
        )
        saved = self._write_version(
            key,
            _Save(
                network,
                title,
                description,
                parent_sha,
                current=advance,
                authoring_run_id=authored_by.run_id,
                attempt_id=authored_by.attempt_id,
            ),
        )
        logger.info(
            "run %s authored version %d of network %r (project %r); current version %s",
            authored_by.run_id,
            saved.info.version_number,
            key.name,
            key.project,
            "advanced" if saved.advanced else "unchanged",
        )
        return saved.info

    def _version_this_attempt_wrote(self, attempt_id: str) -> VersionInfo | None:
        commit_sha = _git.resolve_ref(self._root, _attempt_ref(str(attempt_id)))
        if commit_sha is None:
            return None
        return _to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha))

    def _tip_guard_for(self, key: NetworkKey) -> _TipGuard:
        project, name = _segments_for(key)
        ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        current_sha = _git.resolve_ref(self._root, ref)
        if current_sha is None:
            log_and_raise(logger, NetworkNotFoundError(key))
        return _TipGuard(ref, current_sha)

    def _version_sha_of(self, key: NetworkKey, version_id: VersionId) -> str:
        project, name = _segments_for(key)
        sha = str(version_id)
        version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, sha)
        if _git.resolve_ref(self._root, version_ref) is None:
            log_and_raise(logger, VersionNotFoundError(key, version_id))
        return sha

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
            log_and_raise(logger, NetworkNotFoundError(key))
        if version_id is None:
            return current_sha
        commit_sha = str(version_id)
        version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, commit_sha)
        if _git.resolve_ref(self._root, version_ref) is None:
            log_and_raise(logger, VersionNotFoundError(key, version_id))
        return commit_sha

    def get_summary(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkSummary:
        _, name = _segments_for(key)
        commit_sha = self._commit_for(key, version_id)
        return summary_of(
            self._document_at(name, commit_sha),
            _to_version_info(commit_sha, _git.read_commit_metadata(self._root, commit_sha)),
        )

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
            log_and_raise(logger, NetworkNotFoundError(key))
        record = self._record_at(name, current_sha)
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record

    def _network_at(self, name_segment: str, commit_sha: str) -> NetworkModel:
        try:
            return _git.network_in_commit(self._root, name_segment, commit_sha, self._limits)
        except ValidationError as unreadable:
            # Named from the metadata, which is readable when only the components or
            # parameters were refused. When an identity field is what failed, this
            # call raises the corrupt-record error itself, already logged.
            metadata = self._metadata_at(name_segment, commit_sha)
            key = f"{metadata.project_name}/{metadata.name}"
            log_and_raise(logger, CorruptRecordError(key), unreadable)

    def _metadata_at(self, name_segment: str, commit_sha: str) -> NetworkMetadata:
        """The record-level fields, without validating components or parameters.

        Raises CorruptRecordError when even these are unreadable, naming the blob:
        there is no identity left to name it by, and the ref segments are one-way.
        """
        try:
            return NetworkMetadata.model_validate(self._document_at(name_segment, commit_sha))
        except ValidationError as unreadable:
            log_and_raise(
                logger,
                CorruptRecordError(f"{self._root}@{commit_sha}:{name_segment}.json"),
                unreadable,
            )

    def _record_at(self, name_segment: str, commit_sha: str) -> NetworkRecord:
        metadata = self._metadata_at(name_segment, commit_sha)
        return NetworkRecord(
            key=metadata.network_key,
            framework_name=metadata.framework_name,
            created_at=_git.root_commit_date(self._root, commit_sha),
            current_version=_to_version_info(
                commit_sha, _git.read_commit_metadata(self._root, commit_sha)
            ),
        )

    def _document_at(self, name_segment: str, commit_sha: str) -> dict[str, Any]:
        """The commit's stored network document, with no partition extracted."""
        content = _git.read_blob_at_path(self._root, commit_sha, f"{name_segment}.json")
        document: dict[str, Any] = json.loads(content)
        return document

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        project, name = _segments_for(key)
        current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
        if _git.resolve_ref(self._root, current_ref) is None:
            log_and_raise(logger, NetworkNotFoundError(key))

        versions_prefix = GitJSONNetworkWarehouse.network_versions_prefix(project, name)
        refs = _git.list_refs(self._root, versions_prefix)

        read = [(sha, _git.read_commit_metadata(self._root, sha)) for _, sha in refs]
        read.sort(key=lambda pair: (pair[1].written_at, pair[1].version_number, pair[0]))
        infos = select_versions(
            [_to_version_info(sha, meta) for sha, meta in read],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )
        logger.debug(
            "read history for network %r (project %r): %d version(s)",
            key.name,
            key.project,
            len(infos),
        )
        return infos

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        # Refuses to delete the current version below, so the mirror - which only
        # ever holds current - has nothing to update here.
        #
        # Held across the checks and the ref removal all the same, the same lock a
        # write holds: the derived-version count reads the version refs already
        # published, so a write mid-transaction is a child this cannot see, and
        # without the lock it would remove the parent that child was committed
        # against. Under it, one of the two goes second and sees the other.
        project, name = _segments_for(key)
        with self._mirror.held(key):
            current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
            current_sha = _git.resolve_ref(self._root, current_ref)
            if current_sha is None:
                log_and_raise(logger, NetworkNotFoundError(key))
            target_sha = str(version_id)
            version_ref = GitJSONNetworkWarehouse.network_version_ref(project, name, target_sha)
            if _git.resolve_ref(self._root, version_ref) is None:
                log_and_raise(logger, VersionNotFoundError(key, version_id))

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
                log_and_raise(
                    logger, VersionHasDerivedVersionsError(key, version_id, derived_count)
                )

            _git.delete_refs(self._root, [version_ref, *self._attempt_refs_naming({target_sha})])
        logger.info(
            "deleted version %s of network %r (project %r)", target_sha, key.name, key.project
        )

    def delete(self, key: NetworkKey) -> None:
        # Held across the whole of this, the same lock a write holds across its own
        # ref move and mirror publish: without it, a write racing an in-flight
        # delete could move current between this reading which refs to remove and
        # this removing them, so the delete would remove whatever current now
        # points to - the write's own new version - taking a reported-successful
        # write down with it.
        project, name = _segments_for(key)
        with self._mirror.held(key):
            current_ref = GitJSONNetworkWarehouse.network_current_ref(project, name)
            if _git.resolve_ref(self._root, current_ref) is None:
                log_and_raise(logger, NetworkNotFoundError(key))
            version_refs = _git.list_refs(
                self._root, GitJSONNetworkWarehouse.network_versions_prefix(project, name)
            )
            # Removed before git's refs, not after: if this raises, current stays
            # exactly where it was, so a retry is an ordinary delete rather than
            # leaving git with no ref for a file the mirror never actually lost -
            # which the migration scan would otherwise read as a brand new record.
            self._mirror.remove(key)
            _git.delete_refs(
                self._root,
                [
                    *(ref for ref, _ in version_refs),
                    current_ref,
                    _git.network_mirror_ref(project, name),
                    *self._attempt_refs_naming({sha for _, sha in version_refs}),
                ],
            )
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def _attempt_refs_naming(self, shas: set[str]) -> list[str]:
        """An attempt ref outliving the version it names would answer a replayed publish
        with a version id no read can resolve, so the two go together."""
        return [
            ref
            for ref, sha in _git.list_refs(
                self._root, GitJSONNetworkWarehouse.attempt_refs_prefix()
            )
            if sha in shas
        ]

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
        keys = sorted(self._metadata_at(segment, sha).network_key for segment, sha in tips)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
