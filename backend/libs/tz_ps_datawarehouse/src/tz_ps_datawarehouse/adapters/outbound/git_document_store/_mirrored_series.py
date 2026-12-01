"""The current version's parquet where the live mirror already holds it, so a read of
that version runs no git command for its numbers.

``_json_mirror`` keeps the current version on the filesystem in the layout the
NON_VERSIONED adapters read, and ``_git.record_mirror_publish`` records the commit it
published and the mtime it left. Those two facts are what let a read open the mirror's
parquet in place instead of extracting the wanted partitions out of git: the commit says
the mirror holds the version the read asks for, and the mtime says nothing has edited it
since.
"""

from __future__ import annotations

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


@dataclass(frozen=True)
class MirroredSeries:
    """The mirror's parquet, and the publish marker that proved it held one commit."""

    stored: StoredSeries
    root: Path
    project: str
    name: str
    published: MirrorPublish

    def is_still_published(self) -> bool:
        """Whether the marker this was found by is still the mirror's. A publish writes a
        fresh directory and removes the one before it, so a read that started on the
        older one read numbers no version holds."""
        path = build_network_record_path_from_segments(self.root, self.project, self.name)
        return (
            find_mirror_publish(self.root, build_network_mirror_ref(self.project, self.name))
            == self.published
            and path.exists()
            and path.stat().st_mtime_ns == self.published.mtime_ns
        )


def find_mirrored_series(
    root: Path, project: str, name: str, commit_sha: str, limits: DuckdbLimits
) -> MirroredSeries | None:
    """The mirror's parquet, where the mirror holds what ``commit_sha`` published and
    nothing has touched it since. None sends the caller to git, as a root older than the
    mirror, an older version and a failed publish each do."""
    published = find_mirror_publish(root, build_network_mirror_ref(project, name))
    path = build_network_record_path_from_segments(root, project, name)
    if published is None or published.commit_sha != commit_sha or not path.exists():
        return None
    if path.stat().st_mtime_ns != published.mtime_ns:
        return None
    return MirroredSeries(_build_stored_series(path, limits), root, project, name, published)


def read_from_the_mirror(
    mirrored: MirroredSeries, read: Callable[[StoredSeries], _Answer]
) -> _Answer | None:
    """What ``read`` answers from the mirror's parquet, and None where a publish replaced
    the files it opened. The marker is read again after ``read``, because that publish
    can land part way through it; a failure with the marker still in place is the read's
    own, and raises."""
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
    selected: dict[str, Any],
    limits: DuckdbLimits,
) -> bool:
    """Whether ``target`` holds the mirror's rows. It is discarded where the mirror could
    not answer, so the caller writes it again from the commit."""

    def _write(stored: StoredSeries) -> bool:
        write_selected_series(target, selected, stored, limits)
        return True

    if read_from_the_mirror(mirrored, _write) is not None:
        return True
    target.discard()
    return False


def _build_stored_series(path: Path, limits: DuckdbLimits) -> StoredSeries:
    payload = StoredNetwork.payload_in(path)
    return StoredSeries(
        build_series_directory(path, str(payload.get(SERIES_KEY, SERIES_DIRECTORY))), limits
    )
