"""The two jobs that fill in ahead of the user what a page load would otherwise work out:
the store of value-query answers, and the file of series aggregates a version whose commit
holds none of them lacks."""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any, Final

from tz_ps_datawarehouse import MAX_STORED_ANSWERS_FOR_A_VERSION, SeriesAggregatesWriter
from tz_ps_models import (
    NetworkKey,
    NetworkRecord,
    Panel,
    ValueQuery,
    VersionId,
    ViewContent,
)
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import (
    MAX_STORED_ANSWER_NUMBERS,
    build_answer_key,
    is_readable_stored_answer,
    is_storable_answer,
)
from tz_ps_ports import (
    MAX_PARTS_PER_FIRING,
    JobSize,
    ScheduledJob,
    UnknownScheduledJobError,
    set_log_context,
)

from tz_ps_conductor.errors import (
    InvalidFormulaError,
    InvalidValueQueryError,
    QueryTooLargeError,
    ReadBudgetFullError,
)
from tz_ps_conductor.network_walk import iterate_current_network_records
from tz_ps_conductor.project import Project, ProjectFactory
from tz_ps_conductor.read_limits import ReadBudget
from tz_ps_conductor.value_queries import PlannedValues

logger = logging.getLogger(__name__)

QUERY_ANSWERS_JOB: Final = "write-missing-query-answers"
SERIES_AGGREGATES_JOB: Final = "write-missing-series-aggregates"

_EVERY_FIFTH_MINUTE: Final = "0 */5 * * * *"
_LOWEST_PRIORITY: Final = 19
_THREAD_NAME: Final = "query-answers-part"
_TRIED_AND_UNANSWERED: Final = ""
"""What a panel with no answer to store is filed under its digest as.
``parse_stored_grouped_values`` answers None for it, so a reader needs no second marker, and
``_is_a_held_answer`` keeps the job off that panel."""

_LOOKUP_HELD_NUMBERS: Final = MAX_STORED_ANSWERS_FOR_A_VERSION * MAX_STORED_ANSWER_NUMBERS
"""What the walk for the next missing answer holds while it reads one version's answers. A
read of one answer parses the whole stored blob, which holds every answer of that version,
so the walk reserves what the caps allow one blob to hold. Stored text costs less for each
number than an array does, so the reservation is above what the walk holds."""

_AGGREGATES_HELD_NUMBERS: Final = 0
"""What the series aggregates job holds in this process for each number it groups. The
statement groups the version's values inside DuckDB and writes the answer to a file, so
only DuckDB's own cap is reserved."""

_PERMANENT_FAILURES: Final = (
    InvalidFormulaError,
    InvalidValueQueryError,
    LabelRequiredError,
    QueryTooLargeError,
)
"""The failures of a panel that a later firing cannot do better on, so the panel is filed
as tried. Every other failure leaves the panel for a later firing."""


def _record_nothing(thread_id: int) -> None:
    return None


@dataclass(frozen=True)
class TidyUpPace:
    firing_seconds: float = 120.0
    pause_multiple: float = 1.0
    read_seconds: Callable[[], float] = time.monotonic
    record_thread: Callable[[int], None] = field(default=_record_nothing)

    @property
    def working_seconds(self) -> float:
        """A firing takes its pause by ending early, because a part that slept would hold
        the one queue slot that the exports share."""
        return self.firing_seconds / (1.0 + self.pause_multiple)


@dataclass(frozen=True)
class MissingAnswer:
    key: NetworkKey
    version_id: VersionId
    digest: str
    query: ValueQuery
    run_values_revision: str
    """The run values revision ``digest`` was built on, so a write under ``digest`` is
    guarded on the revision the digest itself holds."""


class _Firing[T]:
    """The window and the walk of one job. Each job holds its own, because the two jobs
    share one queue, so a part of one job runs between two parts of the other."""

    def __init__(self, pace: TidyUpPace) -> None:
        self._pace = pace
        self._ends_at: float | None = None
        self._parts = 0
        self._walk: Iterator[T] | None = None

    def set_the_window(self) -> None:
        """The firing's first part opens the window and the part that answers False closes
        it, so the next firing walks the networks again from the start."""
        if self._ends_at is None:
            self._ends_at = self._pace.read_seconds() + self._pace.working_seconds
            self._parts = 0
            self.clear_the_walk()

    def record_the_part(self) -> None:
        """A firing that runs MAX_PARTS_PER_FIRING parts ends with no part answering False,
        so the window is closed here; the next firing opens one of its own instead of
        finding this one spent and ending at once."""
        self._parts += 1
        if self._parts >= MAX_PARTS_PER_FIRING:
            self.clear_the_window()

    def is_spent(self) -> bool:
        return self._ends_at is not None and self._pace.read_seconds() >= self._ends_at

    def clear_the_window(self) -> None:
        self._ends_at = None
        self.clear_the_walk()

    def clear_the_walk(self) -> None:
        self._walk = None

    def iterate_members(self, build_walk: Callable[[], Iterator[T]]) -> Iterator[T]:
        """The one walk of this firing, so its parts cost one pass over the networks and
        not one pass each."""
        if self._walk is None:
            self._walk = build_walk()
        return self._walk


class TidyUpJobs:
    """``tz_ps_ports.ScheduledJobs`` over the two jobs above: the panels of each network's
    first view, and the series aggregates of each network's current version."""

    def __init__(
        self,
        projects: ProjectFactory,
        read_budget: ReadBudget,
        pace: TidyUpPace | None = None,
        aggregates_writer: SeriesAggregatesWriter | None = None,
    ) -> None:
        self._projects = projects
        self._warehouse = projects.warehouse
        self._read_budget = read_budget
        self._pace = TidyUpPace() if pace is None else pace
        self._aggregates_writer = aggregates_writer
        self._answers_firing: _Firing[MissingAnswer] = _Firing(self._pace)
        self._aggregates_firing: _Firing[NetworkRecord] = _Firing(self._pace)
        self._firing_by_job: dict[str, _Firing[Any]] = {
            QUERY_ANSWERS_JOB: self._answers_firing,
            SERIES_AGGREGATES_JOB: self._aggregates_firing,
        }

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [
            ScheduledJob(
                QUERY_ANSWERS_JOB,
                _EVERY_FIFTH_MINUTE,
                is_due_at_start=True,
                size=JobSize.IN_PROCESS,
            ),
            ScheduledJob(
                SERIES_AGGREGATES_JOB,
                _EVERY_FIFTH_MINUTE,
                is_due_at_start=True,
                size=JobSize.IN_PROCESS,
            ),
        ]

    def run_scheduled_job(self, name: str) -> bool:
        part = self._get_part_of_job(name)
        try:
            return _PartOnItsOwnThread(self._pace, name, part).run_part()
        except BaseException:
            # The firing's window would stay open, and the next firing would spend it at once.
            self._firing_by_job[name].clear_the_window()
            raise

    def _get_part_of_job(self, name: str) -> Callable[[], bool]:
        if name == QUERY_ANSWERS_JOB:
            return self._write_next_answer
        if name == SERIES_AGGREGATES_JOB:
            return self._write_next_aggregates
        raise UnknownScheduledJobError(name)

    def _run_a_part_within[T](self, firing: _Firing[T], write_next: Callable[[], bool]) -> bool:
        firing.set_the_window()
        if not firing.is_spent() and write_next():
            firing.record_the_part()
            return True
        firing.clear_the_window()
        return False

    def _write_next_aggregates(self) -> bool:
        return self._run_a_part_within(
            self._aggregates_firing, self._write_the_aggregates_of_the_next_version
        )

    def _write_the_aggregates_of_the_next_version(self) -> bool:
        records = self._aggregates_firing.iterate_members(self._iterate_network_records)
        try:
            return any(
                self._write_the_aggregates_of(record)
                for record in self._iterate_until_spent(self._aggregates_firing, records)
            )
        except ReadBudgetFullError:
            logger.info("the read budget is full, so the firing stops")
            return False

    def _iterate_until_spent[T](self, firing: _Firing[Any], members: Iterator[T]) -> Iterator[T]:
        """A part that reads a long run of networks with nothing to do would hold the queue
        slot past the window. The walk keeps its place, so no member is passed over."""
        for member in members:
            yield member
            if firing.is_spent():
                return

    def _iterate_network_records(self) -> Iterator[NetworkRecord]:
        return iterate_current_network_records(self._warehouse.projects)

    def _write_the_aggregates_of(self, record: NetworkRecord) -> bool:
        return self._read_budget.run_read_in_this_thread(
            self._projects.read_limits.calculate_reservation_bytes(_AGGREGATES_HELD_NUMBERS),
            lambda: self._write_the_aggregates_unless_they_fail(record),
        )

    def _write_the_aggregates_unless_they_fail(self, record: NetworkRecord) -> bool:
        try:
            return self._warehouse.write_missing_version_aggregates(
                record.key, record.version.version_id, self._aggregates_writer
            )
        except Exception:
            logger.warning(
                "the series aggregates of network %r were not written",
                record.key.name,
                exc_info=True,
            )
            return False

    def _write_next_answer(self) -> bool:
        return self._run_a_part_within(self._answers_firing, self._write_the_next_answer)

    def _write_the_next_answer(self) -> bool:
        try:
            found = self.find_next_missing_answer()
        except ReadBudgetFullError:
            logger.info("the read budget is full, so the firing stops")
            return False
        return found is not None and self._write_answer_of(found)

    def _write_answer_of(self, found: MissingAnswer) -> bool:
        """False once the read budget is full, which ends the firing: a job must never take
        the bytes a request waits for, and a later firing finds the panel again."""
        try:
            self._write_stored_answer(found)
        except ReadBudgetFullError:
            logger.info("the read budget is full, so the firing stops")
            return False
        except _PERMANENT_FAILURES:
            logger.warning(
                "a panel of network %r holds a query this version cannot answer",
                found.key.name,
                exc_info=True,
            )
            self._record_a_tried_panel(found)
        except Exception:
            logger.warning(
                "the answer of a panel of network %r was not worked out",
                found.key.name,
                exc_info=True,
            )
        return True

    def _write_stored_answer(self, found: MissingAnswer) -> None:
        project = self._projects.build_known_project(found.key.project)
        planned = project.read_value_plan(found.key.name, found.query, version_id=found.version_id)
        if not self._read_and_store_within_the_budget(project, planned):
            self._record_a_tried_panel(found)

    def _read_and_store_within_the_budget(self, project: Project, planned: PlannedValues) -> bool:
        """The read, the check and the write under one reservation, because the answer stays
        in memory until the write ends, so the job cannot take the process past the budget."""
        return self._read_budget.run_read_in_this_thread(
            planned.reservation_bytes, lambda: self._read_and_store(project, planned)
        )

    def _read_and_store(self, project: Project, planned: PlannedValues) -> bool:
        grouped = project.read_planned_values(planned)
        # Asked here as well as inside the write, because only the job files a tried panel.
        if not is_storable_answer(grouped):
            return False
        project.write_stored_values(planned, grouped)
        return True

    def _record_a_tried_panel(self, found: MissingAnswer) -> None:
        try:
            self._warehouse.networks.write_query_answers(
                found.key,
                {found.digest: _TRIED_AND_UNANSWERED},
                version_id=found.version_id,
                expected_run_values=found.run_values_revision,
            )
        except Exception:
            logger.warning("a tried panel of network %r was not recorded", found.key.name)

    def find_next_missing_answer(self) -> MissingAnswer | None:
        """The next saved panel whose answer the version does not hold. The walk keeps its
        place between calls; ``clear_the_walk`` starts it again. It runs under the budget,
        because a read of one stored answer parses every answer that version holds."""
        missing = self._answers_firing.iterate_members(self._iterate_missing_answers)
        return self._read_budget.run_read_in_this_thread(
            self._projects.read_limits.calculate_bounded_held_bytes(_LOOKUP_HELD_NUMBERS),
            lambda: next(missing, None),
        )

    def clear_the_walk(self) -> None:
        self._answers_firing.clear_the_walk()

    def _iterate_missing_answers(self) -> Iterator[MissingAnswer]:
        records = iterate_current_network_records(self._warehouse.projects)
        for record in self._iterate_until_spent(self._answers_firing, records):
            yield from self._iterate_missing_in(record)

    def _iterate_missing_in(self, record: NetworkRecord) -> Iterator[MissingAnswer]:
        panels = self._list_first_view_panels(record)
        if not panels:
            return
        revision = self._find_run_values_revision(record)
        if revision is None:
            return
        for panel in panels:
            found = self._find_missing_answer_of(record, panel, revision)
            if found is not None:
                yield found

    def _find_run_values_revision(self, record: NetworkRecord) -> str | None:
        """None where the read failed, which leaves the network to a later firing: an answer
        stored under a guessed revision is an answer no reader ever finds."""
        try:
            return self._warehouse.networks.read_run_values_revision(
                record.key, version_id=record.version.version_id
            )
        except Exception:
            logger.warning(
                "could not read the run values revision of network %r",
                record.key.name,
                exc_info=True,
            )
            return None

    def _list_first_view_panels(self, record: NetworkRecord) -> Sequence[Panel]:
        """The first view in the stored tab order, which is the view a page opens on. A
        network that has saved no view shows its framework's starting views instead, so the
        first of those is what a page load asks."""
        try:
            views = self._warehouse.views.find(record.key)
        except Exception:
            logger.warning("could not read the views of network %r", record.key.name, exc_info=True)
            return ()
        found = views if views else self._list_starting_views(record)
        return found[0].panels if found else ()

    def _list_starting_views(self, record: NetworkRecord) -> tuple[ViewContent, ...]:
        framework = get_framework_or_fallback(record.framework_name)
        return framework.starting_views.build_for_timesteps(record.timesteps)

    def _find_missing_answer_of(
        self, record: NetworkRecord, panel: Panel, run_values_revision: str
    ) -> MissingAnswer | None:
        if panel.query is None:
            return None
        query = build_value_query(panel.query)
        found = MissingAnswer(
            record.key,
            record.version.version_id,
            build_answer_key(record, query, run_values_revision),
            query,
            run_values_revision,
        )
        return None if self._holds_answer_for(found) else found

    def _holds_answer_for(self, found: MissingAnswer) -> bool:
        try:
            held = self._warehouse.networks.find_query_answer(
                found.key, found.digest, version_id=found.version_id
            )
        except Exception:
            # A version a save moved under the read says nothing about what it holds.
            logger.warning(
                "could not read the stored answers of network %r", found.key.name, exc_info=True
            )
            return True
        return held is not None and _is_a_held_answer(held)


def _is_a_held_answer(held: str) -> bool:
    """A tried panel's marker counts as held, so a later firing does not work that panel
    out again, but a text an earlier ``ANSWER_FORMAT`` wrote reads as nothing, so its panel
    is missing and the job fills it."""
    return held == _TRIED_AND_UNANSWERED or is_readable_stored_answer(held)


class _PartOnItsOwnThread:
    """The part owns its thread, so the lowest priority it asks for dies with the thread: a
    thread cannot raise its own priority again without privilege, so a pooled thread would
    serve requests at the lowest priority for the rest of the process's life."""

    def __init__(self, pace: TidyUpPace, job_name: str, write_answer: Callable[[], bool]) -> None:
        self._pace = pace
        self._job_name = job_name
        self._write_answer = write_answer
        self._is_answered = False
        self._failure: BaseException | None = None

    def run_part(self) -> bool:
        thread = threading.Thread(target=self._run_the_work, name=_THREAD_NAME, daemon=True)
        thread.start()
        thread.join()
        if self._failure is not None:
            raise self._failure
        return self._is_answered

    def _run_the_work(self) -> None:
        # Set here, because the caller's log context does not reach a thread it starts.
        with set_log_context(job=self._job_name):
            try:
                _set_the_lowest_priority()
                self._pace.record_thread(threading.get_ident())
                self._is_answered = self._write_answer()
            except BaseException as failure:  # noqa: BLE001
                self._failure = failure


def _set_the_lowest_priority() -> None:
    # Only Linux counts a thread as a task, so the same call on a mac or a BSD would move
    # the whole process and slow every request the API serves.
    if sys.platform.startswith("linux"):
        os.setpriority(os.PRIO_PROCESS, 0, _LOWEST_PRIORITY)
