from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from datetime import datetime

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectNotFoundError,
    ProjectWarehouse,
    RunNameSpan,
)
from tz_ps_datawarehouse.renames import RenameTimeline, build_rename_timeline, list_name_spans
from tz_ps_models import (
    NetworkAlias,
    NetworkKey,
    NetworkRecord,
    NetworkRef,
    ProjectAlias,
    Run,
    StoredVersionInput,
)

logger = logging.getLogger(__name__)


class RunNetworks:
    """What a client is told about the network of each of a page of runs: the name the
    warehouse holds for it now, and whether the warehouse still holds it at all.

    One of these answers the whole page. A rename read between two runs would move one
    run's key and not another's, so every answer comes from one read of the renames and
    one read of the records of each project the page names. A read that fails leaves every
    run as it was, rather than breaking the page that lists it or failing a cancel that
    already happened.
    """

    def __init__(
        self, runs: Sequence[Run], networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        self._networks = networks
        self._projects = projects
        self._reading: _NetworkReading | None = _read_the_networks(runs, networks, projects)
        self._absent_run_ids = self._list_absent_run_ids(runs)

    def find_current_reference(self, run: Run) -> NetworkRef | None:
        """The run's network under the names it holds now, decided by the windows
        ``Runner.list_runs`` filters on, so a run reads under the name that lists it. A
        name that another network holds now answers as the run was submitted. None for a
        run of a handover, which names no stored network."""
        reference = _find_stored_reference(run)
        if reference is None or self._reading is None:
            return reference
        key = NetworkKey(project=reference.project, name=reference.name)
        moved = self._reading.timeline.find_current_key(key, as_of=run.created_at)
        if moved is None or not self._reading.holds_the_run(moved, key, run.created_at):
            return reference
        return reference.model_copy(update={"project": moved.project, "name": moved.name})

    def is_network_absent(self, run: Run) -> bool:
        """Whether the warehouse no longer holds the stored network the run names, so
        nothing the run points at can still be opened. A run that read a handover names no
        stored network, so it is never one of these."""
        return run.run_id in self._absent_run_ids

    def _list_absent_run_ids(self, runs: Sequence[Run]) -> frozenset[str]:
        if self._reading is None:
            return frozenset()
        absent = frozenset(run.run_id for run in runs if self._reading.is_absent(run))
        if not absent:
            return absent
        return absent & self._read_the_still_absent_run_ids(
            [run for run in runs if run.run_id in absent]
        )

    def _read_the_still_absent_run_ids(self, absent: Sequence[Run]) -> frozenset[str]:
        """Those of ``absent`` a second read of the renames also reads as absent. A rename
        that commits after the first read leaves the run's key with no record, which reads
        the same as a delete. A failed second read leaves the first read's answer, which
        already stands."""
        again = _read_the_networks(absent, self._networks, self._projects)
        if again is None:
            return frozenset(run.run_id for run in absent)
        return frozenset(run.run_id for run in absent if again.is_absent(run))


class _NetworkReading:
    """Every rename, and the record of every network of each project a page of runs names,
    each read once."""

    def __init__(
        self,
        project_aliases: Sequence[ProjectAlias],
        network_aliases: Sequence[NetworkAlias],
        timeline: RenameTimeline,
        records: Mapping[NetworkKey, NetworkRecord],
        unreadable_projects: frozenset[str],
    ) -> None:
        self.project_aliases = project_aliases
        self.network_aliases = network_aliases
        self.timeline = timeline
        self._records = records
        self._unreadable_projects = unreadable_projects
        self._spans: dict[NetworkKey, tuple[RunNameSpan, ...]] = {}

    def is_absent(self, run: Run) -> bool:
        reference = _find_stored_reference(run)
        if reference is None:
            return False
        submitted_under = NetworkKey(project=reference.project, name=reference.name)
        key = self.timeline.find_current_key(submitted_under, as_of=run.created_at) or (
            submitted_under
        )
        if key.project in self._unreadable_projects:
            # A fault proves nothing, so the run reads as it did before rather than
            # breaking the page that lists it or failing a cancel that already happened.
            return False
        record = self._records.get(key)
        if record is None or run.created_at < record.created_at:
            return True
        return not any(
            _is_inside_span(span, submitted_under, run.created_at)
            for span in self._list_name_spans(key)
        )

    def holds_the_run(self, moved: NetworkKey, key: NetworkKey, created_at: datetime) -> bool:
        return any(
            span.project == key.project
            and span.network == key.name
            and _is_within(span, created_at)
            for span in self._read_spans_since_creation(moved)
        )

    def _read_spans_since_creation(self, key: NetworkKey) -> tuple[RunNameSpan, ...]:
        if key not in self._spans:
            self._spans[key] = tuple(self._build_spans_since_creation(key))
        return self._spans[key]

    def _build_spans_since_creation(self, key: NetworkKey) -> list[RunNameSpan]:
        listed = self._list_name_spans(key)
        record = self._records.get(key)
        if record is None:
            return list(listed)
        return build_spans_since_creation_date(listed, record.created_at)

    def _list_name_spans(self, key: NetworkKey) -> Sequence[RunNameSpan]:
        return list_name_spans(self.project_aliases, self.network_aliases, key.project, key.name)


def _read_the_networks(
    runs: Sequence[Run], networks: NetworkWarehouse, projects: ProjectWarehouse
) -> _NetworkReading | None:
    """None when the renames could not be read, so no run reads as absent and every run
    reads under the name it was submitted with."""
    try:
        project_aliases = projects.list_aliases()
        network_aliases = networks.list_aliases()
    except Exception:
        logger.warning("could not read the renames, so each run stays as it was", exc_info=True)
        return None
    timeline = build_rename_timeline(project_aliases, network_aliases)
    records: dict[NetworkKey, NetworkRecord] = {}
    unreadable: set[str] = set()
    for project in _list_named_projects(runs, timeline):
        _read_the_records_of(projects, project, records, unreadable)
    return _NetworkReading(
        project_aliases, network_aliases, timeline, records, frozenset(unreadable)
    )


def _read_the_records_of(
    projects: ProjectWarehouse,
    project: str,
    records: dict[NetworkKey, NetworkRecord],
    unreadable: set[str],
) -> None:
    """One read answers every network of the project, so a page of runs costs no read of
    its own for each run. A project the warehouse no longer holds holds no network, so
    every run of one reads as absent."""
    try:
        listed = projects.list_network_records(project)
    except ProjectNotFoundError:
        return
    except Exception:
        logger.warning(
            "could not read the networks of project %r, so its runs stay as they are",
            project,
            exc_info=True,
        )
        unreadable.add(project)
        return
    records.update({record.key: record for record in listed})


def _list_named_projects(runs: Sequence[Run], timeline: RenameTimeline) -> set[str]:
    """The project of every network a run names, and of the name that network holds now,
    which a project rename moves."""
    named: set[str] = set()
    for run in runs:
        reference = _find_stored_reference(run)
        if reference is None:
            continue
        key = NetworkKey(project=reference.project, name=reference.name)
        named.add(key.project)
        moved = timeline.find_current_key(key, as_of=run.created_at)
        if moved is not None:
            named.add(moved.project)
    return named


def _find_stored_reference(run: Run) -> NetworkRef | None:
    held = run.input
    return held.network if isinstance(held, StoredVersionInput) else None


def build_spans_since_creation(
    spans: Sequence[RunNameSpan], key: NetworkKey, networks: NetworkWarehouse
) -> list[RunNameSpan]:
    """``list_name_spans`` reads a rename's target as free before the rename, so without
    this a run of a deleted network falls inside the span of the network that took its
    name. A network the warehouse no longer holds bounds nothing, so a run of a network
    renamed and then deleted still belongs to the last name that network held."""
    try:
        created_at = networks.get_record(key).created_at
    except NetworkNotFoundError:
        return list(spans)
    return build_spans_since_creation_date(spans, created_at)


def build_spans_since_creation_date(
    spans: Sequence[RunNameSpan], created_at: datetime
) -> list[RunNameSpan]:
    """A caller that already holds the network's creation date, such as a listing that
    reads a page of summaries, bounds the spans without a record read of its own."""
    return [
        span
        if span.created_from is not None and span.created_from >= created_at
        else span.model_copy(update={"created_from": created_at})
        for span in spans
    ]


def _is_inside_span(span: RunNameSpan, key: NetworkKey, submitted_at: datetime) -> bool:
    return (span.project, span.network) == (key.project, key.name) and _is_within(
        span, submitted_at
    )


def _is_within(span: RunNameSpan, at: datetime) -> bool:
    return (span.created_from is None or at >= span.created_from) and (
        span.created_before is None or at < span.created_before
    )
