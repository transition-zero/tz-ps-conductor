"""Project and network renames read as one timeline. A run applies each rename recorded
after it was submitted, in order, to the names it was submitted under; a rename at or
before that moment does not apply, so a run of a network that later took a freed name
stays where it was."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from tz_ps_models import NetworkAlias, NetworkKey, ProjectAlias

from tz_ps_datawarehouse.run_store import RunNameSpan


@dataclass(frozen=True)
class _Name:
    """A network's names, or a project's alone when ``network`` is None."""

    project: str
    network: str | None


@dataclass(frozen=True)
class _Rename:
    renamed_at: datetime
    project: ProjectAlias | None = None
    network: NetworkAlias | None = None

    def find_moved(self, name: _Name) -> _Name | None:
        """Where this rename takes ``name``, or None when it leaves it."""
        if self.project is not None:
            if name.project != self.project.old_name:
                return None
            return _Name(self.project.new_name, name.network)
        alias = self.network
        if alias is None or (name.project, name.network) != (alias.project, alias.old_name):
            return None
        return _Name(name.project, alias.new_name)

    def find_source(self, name: _Name) -> _Name | None:
        """The name this rename moved into ``name``, or None when it moved none."""
        if self.project is not None:
            if name.project != self.project.new_name:
                return None
            return _Name(self.project.old_name, name.network)
        alias = self.network
        if alias is None or (name.project, name.network) != (alias.project, alias.new_name):
            return None
        return _Name(name.project, alias.old_name)


def _build_timeline(
    project_aliases: Sequence[ProjectAlias], network_aliases: Sequence[NetworkAlias]
) -> list[_Rename]:
    return sorted(
        [
            *(_Rename(alias.renamed_at, project=alias) for alias in project_aliases),
            *(_Rename(alias.renamed_at, network=alias) for alias in network_aliases),
        ],
        key=lambda rename: rename.renamed_at,
    )


@dataclass(frozen=True)
class RenameTimeline:
    """Every rename of a project and of a network, oldest first. A listing that maps many
    keys builds one and reads each key through it, because each build sorts the whole
    history of renames."""

    renames: tuple[_Rename, ...]

    def find_current_key(self, key: NetworkKey, *, as_of: datetime) -> NetworkKey | None:
        """Where the network a run submitted at ``as_of`` named ``key`` is now, or None when
        no rename has moved it. Each step continues from its rename's time, so a rename and
        its reverse cannot loop."""
        current, since, renamed = _Name(key.project, key.name), as_of, False
        while True:
            step = next(
                (
                    (rename, moved)
                    for rename in self.renames
                    if rename.renamed_at > since and (moved := rename.find_moved(current))
                ),
                None,
            )
            if step is None:
                if not renamed or current.network is None:
                    return None
                return NetworkKey(project=current.project, name=current.network)
            current, since, renamed = step[1], step[0].renamed_at, True


def build_rename_timeline(
    project_aliases: Sequence[ProjectAlias], network_aliases: Sequence[NetworkAlias]
) -> RenameTimeline:
    return RenameTimeline(tuple(_build_timeline(project_aliases, network_aliases)))


def find_current_key(
    project_aliases: Sequence[ProjectAlias],
    network_aliases: Sequence[NetworkAlias],
    key: NetworkKey,
    *,
    as_of: datetime,
) -> NetworkKey | None:
    """For one key. A caller that maps many builds the timeline once with
    ``build_rename_timeline``."""
    timeline = build_rename_timeline(project_aliases, network_aliases)
    return timeline.find_current_key(key, as_of=as_of)


def list_name_spans(
    project_aliases: Sequence[ProjectAlias],
    network_aliases: Sequence[NetworkAlias],
    project: str,
    network: str | None = None,
) -> list[RunNameSpan]:
    """Every name, and the window of submission times, whose runs belong to what holds
    ``project`` and ``network`` now; the project's runs, whatever their network, when
    ``network`` is None. Walks the timeline backwards: a rename out of a tracked name
    bounds it below, and so does a rename into one, which also adds its source, bounded
    above by the rename. A rename's target was free, so a run under it before the rename
    belongs to something deleted, though ``find_current_key`` still answers that name."""
    tracked: list[tuple[_Name, datetime | None]] = [(_Name(project, network), None)]
    spans: list[RunNameSpan] = []
    for rename in reversed(_build_timeline(project_aliases, network_aliases)):
        still: list[tuple[_Name, datetime | None]] = []
        for name, before in tracked:
            source = rename.find_source(name)
            if rename.find_moved(name) is not None or source is not None:
                spans.append(_build_span(name, rename.renamed_at, before))
            else:
                still.append((name, before))
            if source is not None:
                still.append((source, rename.renamed_at))
        tracked = still
    spans.extend(_build_span(name, None, before) for name, before in tracked)
    return spans


def _build_span(name: _Name, created_from: datetime | None, before: datetime | None) -> RunNameSpan:
    return RunNameSpan(
        project=name.project,
        network=name.network,
        created_from=created_from,
        created_before=before,
    )
