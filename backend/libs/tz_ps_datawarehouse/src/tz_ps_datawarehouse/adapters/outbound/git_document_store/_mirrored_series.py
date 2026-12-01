"""The current version's document and parquet where the live mirror already holds them,
so a read of that version runs no git command for its numbers.

``_json_mirror`` keeps the current version on the filesystem in the layout the
NON_VERSIONED adapters read, and ``_git.record_mirror_publish`` records the commit it
published and the mtime it left. Those facts are what let a read open the mirror's
parquet in place instead of extracting the wanted partitions out of git: the commit says
the mirror holds the version the read asks for, and the mtime says nothing has edited the
record since.

**A read takes the mirror's own document with its parquet, never the commit's.** The two
agree on every number, because the publish wrote the mirror from that commit, but they
need not agree on which series are inline and which are in parquet: that split is the
inline limit in force at each write, and a root written under one limit can be read under
another. A commit document naming a partition the mirror holds inline would read as a
series of no values.

The marker covers the record file alone, so a publish of its own partitions is pinned by
``_is_written_before_the_record``: the publish writes every partition before it writes
the record, so a file newer than the record came from somewhere else.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import (
    MirrorPublish,
    build_network_mirror_ref,
    find_mirror_publish,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_network_record_path_from_segments,
    build_series_directory,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    write_selected_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    SERIES_KEY,
    StoredNetwork,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

_Answer = TypeVar("_Answer")

_NETWORK_KEY = "network"

_READS_THE_MIRROR = os.name != "nt"
"""Windows refuses to unlink a file another handle holds open, and a publish unlinks a
partition its document no longer names (``StoredSeries.discard_partitions_except``). A
read holding the mirror's own files open would fail that publish after git committed it,
so on Windows every read takes the commit."""


@dataclass(frozen=True)
class MirroredSeries:
    """The mirror's document and parquet, and the publish marker that proved the two held
    one commit. The two segments are encoded, as ``_paths`` spells them, never a project
    name and a network name."""

    document: dict[str, Any]
    stored: StoredSeries
    root: Path
    project_segment: str
    name_segment: str
    published: MirrorPublish

    def is_still_published(self) -> bool:
        """Whether the marker this was found by is still the mirror's. A publish writes a
        fresh directory and removes the one before it, so a read that started on the older
        one read numbers no version holds."""
        return (
            _find_publish_of_the_record(self.root, self.project_segment, self.name_segment)
            == self.published
        )


def find_mirrored_series(
    root: Path, project_segment: str, name_segment: str, commit_sha: str, limits: DuckdbLimits
) -> MirroredSeries | None:
    """The mirror's document and parquet, where the mirror holds what ``commit_sha``
    published and nothing has touched them since. None sends the caller to git, as a root
    older than the mirror, an older version, a failed publish and a record another writer
    deleted each do."""
    if not _READS_THE_MIRROR:
        return None
    published = find_mirror_publish(root, build_network_mirror_ref(project_segment, name_segment))
    if published is None or published.commit_sha != commit_sha:
        return None
    return _build_mirrored_series(root, project_segment, name_segment, published, limits)


def read_from_the_mirror(
    mirrored: MirroredSeries, read: Callable[[StoredSeries], _Answer]
) -> _Answer | None:
    """What ``read`` answers from the mirror's parquet, and None where a publish replaced
    the files it opened. The marker is read again after ``read``, because that publish can
    land part way through it; a failure with the marker still in place is the read's own,
    and raises."""
    try:
        answer = read(mirrored.stored)
    except Exception:
        if mirrored.is_still_published():
            raise
        return None
    return answer if mirrored.is_still_published() else None


def write_mirrored_series(
    mirrored: MirroredSeries,
    target: StoredObject,
    select: Callable[[dict[str, Any]], dict[str, Any]],
    limits: DuckdbLimits,
) -> bool:
    """Whether ``target`` holds the mirror's rows. ``select`` keeps the wanted series of
    the mirror's own document. The target is discarded where the mirror could not answer,
    so the caller writes it again from the commit."""

    def _write(stored: StoredSeries) -> bool:
        write_selected_series(target, select(mirrored.document), stored, limits)
        return True

    if read_from_the_mirror(mirrored, _write) is not None:
        return True
    target.discard()
    return False


def _build_mirrored_series(
    root: Path,
    project_segment: str,
    name_segment: str,
    published: MirrorPublish,
    limits: DuckdbLimits,
) -> MirroredSeries | None:
    path = build_network_record_path_from_segments(root, project_segment, name_segment)
    try:
        payload = StoredNetwork.payload_in(path)
        stored = _build_stored_series(path, payload, limits)
        if path.stat().st_mtime_ns != published.mtime_ns or not _is_written_before_the_record(
            stored, published
        ):
            return None
    except OSError:
        return None
    document: dict[str, Any] = payload[_NETWORK_KEY]
    return MirroredSeries(document, stored, root, project_segment, name_segment, published)


def _is_written_before_the_record(stored: StoredSeries, published: MirrorPublish) -> bool:
    """Whether every partition is older than the record that names it, which a publish
    leaves and an edit of its own does not."""
    return all(file.stat().st_mtime_ns <= published.mtime_ns for file in stored.list_files())


def _find_publish_of_the_record(
    root: Path, project_segment: str, name_segment: str
) -> MirrorPublish | None:
    """The marker, and None where the record it names is gone or holds another mtime."""
    published = find_mirror_publish(root, build_network_mirror_ref(project_segment, name_segment))
    path = build_network_record_path_from_segments(root, project_segment, name_segment)
    try:
        if published is None or path.stat().st_mtime_ns != published.mtime_ns:
            return None
    except OSError:
        return None
    return published


def _build_stored_series(path: Path, payload: dict[str, Any], limits: DuckdbLimits) -> StoredSeries:
    return StoredSeries(
        build_series_directory(path, str(payload.get(SERIES_KEY, SERIES_DIRECTORY))), limits
    )
