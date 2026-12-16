from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Collection, Iterator, Mapping
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

from tz_ps_models import NetworkOrder, NetworkSummaryPage

from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    IndexedNetwork,
    NetworkIndex,
    RowReplacement,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path_from_segments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    CurrentVersion,
    StoredNetwork,
    build_summary,
)
from tz_ps_datawarehouse.errors import CorruptRecordError, GitCommandError

logger = logging.getLogger(__name__)

_NETWORKS_PER_BATCH = 1000
"""Documents one ``cat-file --batch`` reads, and the step of a long build's progress log."""


class NetworkSegments(NamedTuple):
    project: str
    name: str


_Refs = Mapping[tuple[str, str], _git.CurrentRef]
_HeldShas = Mapping[tuple[str, str], str]
"""The ``version_sha`` of each row, as the index held it before the refs were read."""


class _Stale(NamedTuple):
    segments: NetworkSegments
    current: _git.CurrentRef


class CurrentNetworkIndex:
    """The index file, kept in step with each network's ``current`` ref. A write that moves
    or removes a ``current`` ref calls ``save_network`` or ``delete_network`` after its ref
    transaction, under the record lock it holds. Those write-through methods log a failure
    and return, because git already holds the change; ``save_index`` and ``update_index``
    raise. A row that disagrees with its ref is wrong. A change git received another way is
    seen by ``update_index``, and a listing checks its own page against the refs. Such a
    repair reads the index before the refs, and changes a row only while it holds the version
    read, so it never undoes a write-through that ran in between."""

    def __init__(self, root: Path, index: NetworkIndex, reads: _git.CachedReads) -> None:
        self._root = root
        self._index = index
        self._reads = reads

    @property
    def reads(self) -> _git.CachedReads:
        return self._reads

    @property
    def is_new(self) -> bool:
        return self._index.is_new

    def save_network(
        self, segments: NetworkSegments, commit_sha: str, document: Mapping[str, Any]
    ) -> None:
        with _log_a_failed_write(f"{segments.project}/{segments.name}"):
            stale = self._build_stale_at(segments, commit_sha)
            created_at = self._reads.read_root_commit_date(commit_sha)
            self._save_built({segments: self._build_indexed(stale, document, created_at)})

    def save_network_from_git(self, segments: NetworkSegments, commit_sha: str) -> None:
        with _log_a_failed_write(f"{segments.project}/{segments.name}"):
            stale = self._build_stale_at(segments, commit_sha)
            self._save_built({segments: self._build_from_git(stale, None)})

    def delete_network(self, segments: NetworkSegments) -> None:
        with _log_a_failed_write(f"{segments.project}/{segments.name}"):
            self._index.delete(*segments)

    def delete_project(self, project_segment: str) -> None:
        with _log_a_failed_write(project_segment):
            self._index.delete_project(project_segment)

    def save_index(self) -> None:
        """The first build. A document comes from the mirror where the mirror holds the
        current version, which costs no git call."""
        held = self._index.read_version_shas()
        refs = _git.read_current_refs(self._root)
        out_of_step = _list_out_of_step(held, refs)
        self._delete_gone(out_of_step, refs, held)
        stale = _list_stale(out_of_step, refs)
        self._save_stale(stale, self._list_in_step_mirrors(stale), held)

    def update_index(self) -> None:
        held = self._index.read_version_shas()
        refs = _git.read_current_refs(self._root)
        out_of_step = _list_out_of_step(held, refs)
        if out_of_step:
            logger.info("updating %d network(s) of the index that git changed", len(out_of_step))
        self._update_networks(out_of_step, refs, held)

    def list_summaries(
        self,
        order: NetworkOrder,
        *,
        project: str | None = None,
        search: str,
        limit: int,
        offset: int,
    ) -> NetworkSummaryPage:
        """Never answers a version that is not current: a row out of step with its ref is
        read again, and the query runs again."""
        while True:
            rows, total = self._index.read_summary_page(
                order, project=project, search=search, limit=limit, offset=offset
            )
            held = _build_held_shas(rows)
            refs = self._read_refs_of(rows)
            out_of_step = _list_out_of_step(held, refs)
            if not out_of_step:
                items = tuple(row.summary for row in rows)
                return NetworkSummaryPage(items=items, total=total)
            self._update_networks(out_of_step, refs, held)

    def read_tallies(self, project: str | None = None) -> dict[str, ProjectTally]:
        return self._index.read_tallies(project)

    def _read_refs_of(self, rows: list[IndexedNetwork]) -> dict[tuple[str, str], _git.CurrentRef]:
        refs = [
            _git.build_network_current_ref(row.project_segment, row.name_segment) for row in rows
        ]
        return _git.read_current_refs(self._root, refs)

    def _update_networks(
        self, out_of_step: list[NetworkSegments], refs: _Refs, held: _HeldShas
    ) -> None:
        self._delete_gone(out_of_step, refs, held)
        self._save_stale(_list_stale(out_of_step, refs), frozenset(), held)

    def _delete_gone(
        self, out_of_step: list[NetworkSegments], refs: _Refs, held: _HeldShas
    ) -> None:
        """``out_of_step`` comes from ``held`` and ``refs``, so a network git no longer holds
        is in ``held``."""
        for segments in out_of_step:
            if segments not in refs:
                self._index.delete_held_at(*segments, held[segments])

    def _build_stale_at(self, segments: NetworkSegments, commit_sha: str) -> _Stale:
        metadata = self._reads.read_commit_metadata(commit_sha)
        return _Stale(segments, _git.CurrentRef(commit_sha, metadata.created_at, metadata.status))

    def _list_in_step_mirrors(self, stale: list[_Stale]) -> frozenset[NetworkSegments]:
        """A mirror file whose publish marker names the current version, and that no one
        changed since that publish."""
        if not stale:
            return frozenset()
        markers = _git.read_published_mirror_markers(self._root, reader=self._reads.reader)
        in_step = set()
        for network in stale:
            marker = markers.get(network.segments)
            path = build_network_record_path_from_segments(self._root, *network.segments)
            if marker is None or marker.commit_sha != network.current.sha or not path.exists():
                continue
            if path.stat().st_mtime_ns == marker.mtime_ns:
                in_step.add(network.segments)
        return frozenset(in_step)

    def _save_stale(
        self, stale: list[_Stale], mirrored: Collection[NetworkSegments], held: _HeldShas
    ) -> None:
        added: list[IndexedNetwork] = []
        for start in range(0, len(stale), _NETWORKS_PER_BATCH):
            batch = stale[start : start + _NETWORKS_PER_BATCH]
            built = self._build_batch(batch, mirrored)
            self._save_built_held_at(built, held)
            added += _list_added(built, held)
            if len(stale) > _NETWORKS_PER_BATCH:
                logger.info("indexed %d of %d networks", start + len(batch), len(stale))
        self._delete_added_since_gone(added)

    def _delete_added_since_gone(self, added: list[IndexedNetwork]) -> None:
        """A delete between the ref read and the insert found no row to remove, so each
        added row is checked against the refs again after the insert."""
        if not added:
            return
        refs = _git.read_current_refs(self._root)
        for network in added:
            if (network.project_segment, network.name_segment) not in refs:
                self._index.delete_held_at(
                    network.project_segment, network.name_segment, network.version_sha
                )

    def _build_batch(
        self, batch: list[_Stale], mirrored: Collection[NetworkSegments]
    ) -> dict[NetworkSegments, IndexedNetwork | None]:
        from_git = [network for network in batch if network.segments not in mirrored]
        entries = [(network.current.sha, f"{network.segments.name}.json") for network in from_git]
        blobs = dict(
            zip(
                (network.segments for network in from_git),
                _git.read_blobs_at_paths(self._root, entries, reader=self._reads.reader),
                strict=True,
            )
        )
        return {
            network.segments: (
                self._build_from_mirror(network)
                if network.segments in mirrored
                else self._build_from_git(network, blobs[network.segments])
            )
            for network in batch
        }

    def _save_built(self, built: Mapping[NetworkSegments, IndexedNetwork | None]) -> None:
        """A network that could not be read is left out of the file."""
        self._index.save_networks(network for network in built.values() if network is not None)
        for segments, network in built.items():
            if network is None:
                self._index.delete(*segments)

    def _save_built_held_at(
        self, built: Mapping[NetworkSegments, IndexedNetwork | None], held: _HeldShas
    ) -> None:
        """As ``_save_built``, but each change holds only while the row is as ``held`` read it."""
        self._index.save_networks_held_at(
            RowReplacement(network, held.get(segments))
            for segments, network in built.items()
            if network is not None
        )
        for segments, network in built.items():
            if network is None and segments in held:
                self._index.delete_held_at(*segments, held[segments])

    def _build_from_mirror(self, stale: _Stale) -> IndexedNetwork | None:
        path = build_network_record_path_from_segments(self._root, *stale.segments)
        try:
            payload = StoredNetwork.payload_in(path)
        except (OSError, CorruptRecordError):
            return self._build_from_git(stale, None)
        try:
            created_at = _normalise_to_whole_seconds(datetime.fromisoformat(payload["created_at"]))
        except (KeyError, TypeError, ValueError) as unreadable:
            self._log_left_out(stale, unreadable)
            return None
        return self._build_indexed(stale, payload.get("network"), created_at)

    def _build_from_git(self, stale: _Stale, blob: bytes | None) -> IndexedNetwork | None:
        """``blob`` is None for a document the batch did not find under the network's name,
        which the cached read looks for under an older one."""
        sha, entry_name = stale.current.sha, f"{stale.segments.name}.json"
        try:
            document = json.loads(
                blob if blob is not None else self._reads.read_blob_at_path(sha, entry_name)
            )
            created_at = self._reads.read_root_commit_date(sha)
        except (CorruptRecordError, GitCommandError, ValueError) as unreadable:
            self._log_left_out(stale, unreadable)
            return None
        return self._build_indexed(stale, document, created_at)

    def _build_indexed(
        self, stale: _Stale, document: Any, created_at: datetime
    ) -> IndexedNetwork | None:
        try:
            current = stale.current
            summary = build_summary(
                document,
                created_at=created_at,
                current=CurrentVersion(current.sha, current.updated_at, current.status),
            )
        except (KeyError, TypeError, ValueError) as unreadable:
            self._log_left_out(stale, unreadable)
            return None
        return IndexedNetwork(*stale.segments, stale.current.sha, summary)

    def _log_left_out(self, stale: _Stale, unreadable: Exception) -> None:
        location = f"{self._root}@{stale.current.sha}:{stale.segments.name}.json"
        logger.warning("left network %s out of the listing: %s", location, unreadable)


@contextmanager
def _log_a_failed_write(subject: str) -> Iterator[None]:
    try:
        yield
    except (sqlite3.Error, OSError, GitCommandError) as failure:
        logger.warning("index write for %s failed, the repair restores it: %s", subject, failure)


def _list_out_of_step(
    held: Mapping[tuple[str, str], str], refs: Mapping[tuple[str, str], _git.CurrentRef]
) -> list[NetworkSegments]:
    keys = held.keys() | refs.keys()
    return sorted(
        NetworkSegments(*key) for key in keys if key not in refs or held.get(key) != refs[key].sha
    )


def _list_stale(
    out_of_step: list[NetworkSegments], refs: Mapping[tuple[str, str], _git.CurrentRef]
) -> list[_Stale]:
    return [_Stale(segments, refs[segments]) for segments in out_of_step if segments in refs]


def _list_added(
    built: Mapping[NetworkSegments, IndexedNetwork | None], held: _HeldShas
) -> list[IndexedNetwork]:
    return [
        network
        for segments, network in built.items()
        if network is not None and segments not in held
    ]


def _build_held_shas(rows: list[IndexedNetwork]) -> dict[tuple[str, str], str]:
    return {(row.project_segment, row.name_segment): row.version_sha for row in rows}


def _normalise_to_whole_seconds(moment: datetime) -> datetime:
    """A git date has whole seconds; a mirror written under NON_VERSIONED does not."""
    aware = moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)
    return aware.astimezone(UTC).replace(microsecond=0)
