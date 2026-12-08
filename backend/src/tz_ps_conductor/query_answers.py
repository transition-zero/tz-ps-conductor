"""The two jobs that fill in ahead of the user what a page load would otherwise work out:
the store of value-query answers, and the file of series aggregates a version saved before
#2820 holds none of."""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import Final

from tz_ps_datawarehouse import SeriesAggregatesWriter
from tz_ps_models import GroupedValues, NetworkKey, NetworkRecord, Panel, ValueQuery, VersionId
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import hash_value_query, is_storable_answer
from tz_ps_ports import ScheduledJob, UnknownScheduledJobError, set_log_context

from tz_ps_conductor.errors import InvalidFormulaError, QueryTooLargeError, ReadBudgetFullError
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
``parse_stored_grouped_values`` answers None for it, so a reader needs no second marker and
the job does not read that panel again."""

_PERMANENT_FAILURES: Final = (InvalidFormulaError, QueryTooLargeError)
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


class QueryAnswers:
    """``tz_ps_ports.ScheduledJobs`` over the panels of each network's first view."""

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
        self._missing: Iterator[MissingAnswer] | None = None
        self._records: Iterator[NetworkRecord] | None = None
        self._firing_ends_at: float | None = None

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [
            ScheduledJob(QUERY_ANSWERS_JOB, _EVERY_FIFTH_MINUTE, is_due_at_start=True),
            ScheduledJob(SERIES_AGGREGATES_JOB, _EVERY_FIFTH_MINUTE, is_due_at_start=True),
        ]

    def run_scheduled_job(self, name: str) -> bool:
        part = self._get_part_of_job(name)
        try:
            return _PartOnItsOwnThread(self._pace, name, part).run_part()
        except BaseException:
            # The firing's window would stay open, and the next firing would spend it at once.
            self._clear_the_firing()
            raise

    def _get_part_of_job(self, name: str) -> Callable[[], bool]:
        if name == QUERY_ANSWERS_JOB:
            return self._write_next_answer
        if name == SERIES_AGGREGATES_JOB:
            return self._write_next_aggregates
        raise UnknownScheduledJobError(name)

    def _write_next_aggregates(self) -> bool:
        self._set_the_firing_window()
        if self._is_the_firing_spent():
            self._clear_the_firing()
            return False
        if self._write_the_aggregates_of_the_next_version():
            return True
        self._clear_the_firing()
        return False

    def _write_the_aggregates_of_the_next_version(self) -> bool:
        """The walk keeps its place between the parts of one firing, as the walk over the
        panels does."""
        if self._records is None:
            self._records = iterate_current_network_records(self._warehouse.projects)
        return any(self._write_the_aggregates_of(record) for record in self._records)

    def _write_the_aggregates_of(self, record: NetworkRecord) -> bool:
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
        self._set_the_firing_window()
        if self._is_the_firing_spent():
            self._clear_the_firing()
            return False
        found = self.find_next_missing_answer()
        if found is not None and self._write_answer_of(found):
            return True
        self._clear_the_firing()
        return False

    def _set_the_firing_window(self) -> None:
        """The firing's first part opens the window and the part that answers False closes
        it, so the next firing walks the networks again from the start."""
        if self._firing_ends_at is None:
            self._firing_ends_at = self._pace.read_seconds() + self._pace.working_seconds
            self.clear_the_walk()

    def _is_the_firing_spent(self) -> bool:
        return self._firing_ends_at is not None and (
            self._pace.read_seconds() >= self._firing_ends_at
        )

    def _clear_the_firing(self) -> None:
        self._firing_ends_at = None
        self.clear_the_walk()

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
        grouped = self._read_within_the_budget(project, planned)
        # Asked here as well as inside the write, because only the job files a tried panel.
        if is_storable_answer(grouped):
            project.write_stored_values(planned, grouped)
            return
        self._record_a_tried_panel(found)

    def _read_within_the_budget(self, project: Project, planned: PlannedValues) -> GroupedValues:
        """Under the bytes a request reserves for the same read, so the job cannot take the
        process past the budget."""
        return self._read_budget.run_read_in_this_thread(
            planned.reservation_bytes, lambda: project.read_planned_values(planned)
        )

    def _record_a_tried_panel(self, found: MissingAnswer) -> None:
        try:
            self._warehouse.networks.write_query_answers(
                found.key, {found.digest: _TRIED_AND_UNANSWERED}, version_id=found.version_id
            )
        except Exception:
            logger.warning("a tried panel of network %r was not recorded", found.key.name)

    def find_next_missing_answer(self) -> MissingAnswer | None:
        """The next saved panel whose answer the version does not hold. The walk keeps its
        place between calls, so the parts of one firing cost one pass over the networks and
        not one pass each; ``clear_the_walk`` starts it again."""
        if self._missing is None:
            self._missing = self._iterate_missing_answers()
        return next(self._missing, None)

    def clear_the_walk(self) -> None:
        self._missing = None
        self._records = None

    def _iterate_missing_answers(self) -> Iterator[MissingAnswer]:
        for record in iterate_current_network_records(self._warehouse.projects):
            yield from self._iterate_missing_in(record)

    def _iterate_missing_in(self, record: NetworkRecord) -> Iterator[MissingAnswer]:
        for panel in self._list_first_view_panels(record.key):
            found = self._find_missing_answer_of(record, panel)
            if found is not None:
                yield found

    def _list_first_view_panels(self, key: NetworkKey) -> Sequence[Panel]:
        """The first view in the stored tab order, which is the view a page opens on."""
        try:
            views = self._warehouse.views.find(key)
        except Exception:
            logger.warning("could not read the views of network %r", key.name, exc_info=True)
            return ()
        return () if not views else views[0].panels

    def _find_missing_answer_of(self, record: NetworkRecord, panel: Panel) -> MissingAnswer | None:
        if panel.query is None:
            return None
        query = build_value_query(panel.query)
        found = MissingAnswer(record.key, record.version.version_id, hash_value_query(query), query)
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
        return held is not None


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
            _set_the_lowest_priority()
            self._pace.record_thread(threading.get_ident())
            try:
                self._is_answered = self._write_answer()
            except BaseException as failure:  # noqa: BLE001
                self._failure = failure


def _set_the_lowest_priority() -> None:
    # Only Linux counts a thread as a task, so the same call on a mac or a BSD would move
    # the whole process and slow every request the API serves.
    if sys.platform.startswith("linux"):
        os.setpriority(os.PRIO_PROCESS, 0, _LOWEST_PRIORITY)
