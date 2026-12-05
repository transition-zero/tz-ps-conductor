"""The current version's document and parquet where the live mirror already holds them,
so a read of that version runs no git command for its numbers.

``_json_mirror`` keeps the current version on the filesystem in the layout the
NON_VERSIONED adapters read, and ``_git.record_mirror_publish`` records the commit it
published and the mtime it left. Those facts are what let a read open the mirror's parquet
in place instead of extracting the wanted partitions out of git: the commit says the
mirror holds the version the read asks for, and the mtime says nothing has edited the
record since.

Three rules make that safe, and each one has a test in
``tests/test_git_mirrored_series_read.py``.

**A read takes the mirror's own document with its parquet, never the commit's.** The two
agree on every number, because the publish wrote the mirror from that commit, but they
need not agree on which series are inline and which are in parquet: that split is the
inline limit in force at each write, and a root written under one limit can be read under
another. A commit document naming a partition the mirror holds inline would read as a
series of no values.

**A mirror whose own document names a partition it holds no file for is left alone.** A
save that keeps its parent's partitions writes the commit's document over them, so a
record migrated under another limit can name a partition that never reached the mirror.
Such a record reads as a series of no values, on this adapter and on NON_VERSIONED alike.

**The record is read without ``record_lock``.** Taking it would create the record's parent
directory, which the start-up scan reads as proof that the record was deleted rather than
that the tree went (``GitJsonNetworkWarehouse._reconcile_a_missing_mirror``), so a read of
a network whose mirror tree is lost would have the next start-up delete that network from
git. Taking it would also wait for a publish that is copying a year of results, which is
the cost this module exists to avoid. Neither is needed: the publish renames the record
into place, so a reader sees one whole version or another, and the marker the read ends
with must still be the one it started from.

The marker covers the record file alone, so the partitions beside it are pinned by their
own mtimes: the publish writes every partition before the record, and a file newer than
the record came from somewhere else. A publish that stops between the record and the
marker leaves a record the marker does not name, and a read finds that by its mtime and
takes the commit. Only a filesystem that stamps both records alike leaves that window
open, and the start-up scan settles the record either way.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

from tz_ps_models import HeldSeries, TimestepWindow
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    list_inline_series,
    list_parquet_series,
    parse_partition_pair,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import (
    MirrorPublish,
    build_network_mirror_ref,
    find_mirror_publish,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_aggregates_path,
    build_network_record_path_from_segments,
    build_series_directory,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._selected_series import (
    write_selected_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import SERIES_KEY
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

_Answer = TypeVar("_Answer")

_NETWORK_KEY = "network"

READS_THE_MIRROR = os.name != "nt"
"""Windows refuses to unlink a file another handle holds open, and a publish unlinks a
partition its document no longer names (``StoredSeries.discard_partitions_except``). A read
holding the mirror's own files open would fail that publish after git committed it, so on
Windows every read takes the commit."""


@dataclass(frozen=True)
class MirroredSeries:
    """The mirror's document, parquet and stored aggregates file, and the publish marker
    that proved they held one commit. The two segments are encoded, as ``_paths`` spells
    them, never a project name and a network name."""

    document: dict[str, Any]
    stored: StoredSeries
    aggregates: Path
    root: Path
    project_segment: str
    name_segment: str
    published: MirrorPublish

    def is_still_published(self) -> bool:
        """Whether the marker this was found by is still the mirror's, and the partitions
        still the ones it named. A publish writes a fresh directory and removes the one
        before it, so a read that started on the older one read numbers no version holds."""
        held = _find_publish_of_the_record(self.root, self.project_segment, self.name_segment)
        return held == self.published and _holds_every_partition_of(
            self.stored, self.document, self.published
        )


def find_mirrored_series(
    root: Path, project_segment: str, name_segment: str, commit_sha: str, limits: DuckdbLimits
) -> MirroredSeries | None:
    """The mirror's document and parquet, where the mirror holds what ``commit_sha``
    published and nothing has touched them since. None sends the caller to git, as a root
    older than the mirror, an older version, a failed publish, a record another writer
    deleted and a record naming a partition it holds no file for each do."""
    if not READS_THE_MIRROR:
        return None
    published = find_mirror_publish(root, build_network_mirror_ref(project_segment, name_segment))
    if published is None or published.commit_sha != commit_sha:
        return None
    return _build_mirrored_series(root, project_segment, name_segment, published, limits)


def find_the_mirrors_answer(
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
    window: TimestepWindow,
) -> tuple[HeldSeries, ...] | None:
    """The series ``target`` holds from the mirror, and None where the mirror could not
    answer. ``select`` keeps the wanted series of the mirror's own document, and ``window``
    the timesteps. The target is discarded where the mirror could not answer, so the caller
    writes it again from the commit."""

    def _write(stored: StoredSeries) -> tuple[HeldSeries, ...]:
        return write_selected_series(target, select(mirrored.document), stored, limits, window)

    try:
        written = find_the_mirrors_answer(mirrored, _write)
    except Exception:
        target.discard()
        raise
    if written is not None:
        return written
    target.discard()
    return None


def _build_mirrored_series(
    root: Path,
    project_segment: str,
    name_segment: str,
    published: MirrorPublish,
    limits: DuckdbLimits,
) -> MirroredSeries | None:
    path = build_network_record_path_from_segments(root, project_segment, name_segment)
    payload = _find_payload(path)
    if payload is None or _find_mtime(path) != published.mtime_ns:
        return None
    document = payload.get(_NETWORK_KEY)
    series_name = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
    stored = StoredSeries(build_series_directory(path, series_name), limits)
    if not isinstance(document, dict) or not _holds_every_partition_of(stored, document, published):
        return None
    return MirroredSeries(
        document,
        stored,
        build_aggregates_path(path, series_name),
        root,
        project_segment,
        name_segment,
        published,
    )


def holds_every_series_named(
    stored: StoredSeries, payload: dict[str, Any], document: dict[str, Any]
) -> bool:
    """Whether the record ``payload`` holds every series ``document`` sends to parquet: a
    file for each partition, and its own document sends each of those series to parquet too.
    The record may send more series to parquet than ``document`` does, because it still holds
    its parent's outputs.

    A series can be shorter than the version's timesteps, so one partition can hold a series
    inline and another in parquet. The partitions alone would then say yes for a record that
    holds inline what ``document`` sends to parquet, and that series reads as no values. A
    series the record holds in parquet and ``document`` holds inline is the same fault the
    other way round: the kept file and the inline values are read together, so that series
    answers two values for each index."""
    held = payload.get(_NETWORK_KEY)
    if not isinstance(held, dict):
        return False
    in_parquet = set(list_parquet_series(held))
    if not set(list_parquet_series(document)) <= in_parquet:
        return False
    if in_parquet & set(list_inline_series(document)):
        return False
    return _list_partitions_named(document) <= _list_partitions_held(stored, stored.list_files())


def _holds_every_partition_of(
    stored: StoredSeries, document: dict[str, Any], published: MirrorPublish
) -> bool:
    """``holds_every_partition_named``, and each file written before the record that names
    it."""
    files = stored.list_files()
    return _list_partitions_named(document) <= _list_partitions_held(
        stored, files
    ) and _is_written_before_the_record(files, published)


def _list_partitions_named(document: dict[str, Any]) -> set[tuple[str, str]]:
    return {
        (identity.component_type, identity.attribute) for identity in list_parquet_series(document)
    }


def _list_partitions_held(stored: StoredSeries, files: Sequence[Path]) -> set[tuple[str, str]]:
    return {parse_partition_pair(stored.build_relative_name(file)) for file in files}


def _is_written_before_the_record(files: Sequence[Path], published: MirrorPublish) -> bool:
    try:
        return all(file.stat().st_mtime_ns <= published.mtime_ns for file in files)
    except OSError:
        return False


def _find_publish_of_the_record(
    root: Path, project_segment: str, name_segment: str
) -> MirrorPublish | None:
    """The marker, and None where the record it names is gone or holds another mtime."""
    published = find_mirror_publish(root, build_network_mirror_ref(project_segment, name_segment))
    if published is None:
        return None
    path = build_network_record_path_from_segments(root, project_segment, name_segment)
    return published if _find_mtime(path) == published.mtime_ns else None


def _find_payload(path: Path) -> dict[str, Any] | None:
    """The mirror record as written, and None where it cannot be read at all: a record
    another writer deleted, a tree that went, and a half-written one a publish left behind
    all send the read to git rather than raising."""
    try:
        payload: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload


def _find_mtime(path: Path) -> int | None:
    try:
        return int(path.stat().st_mtime_ns)
    except OSError:
        return None
