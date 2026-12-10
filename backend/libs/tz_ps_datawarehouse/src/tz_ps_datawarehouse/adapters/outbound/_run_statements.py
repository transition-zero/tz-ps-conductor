"""The run store's statements, over the ``runs`` and ``jobs`` tables of either database."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, NamedTuple

from sqlalchemy import (
    ColumnElement,
    Insert,
    Row,
    ScalarSelect,
    Select,
    Table,
    Update,
    and_,
    case,
    false,
    func,
    or_,
    select,
)
from tz_ps_models import (
    JobStatus,
    NetworkKey,
    Outcome,
    RunMeasurements,
    RunWarning,
    VersionId,
)

from tz_ps_datawarehouse.adapters.outbound._run_kinds import (
    serialize_run_input,
    serialize_run_target,
)
from tz_ps_datawarehouse.adapters.outbound._run_records import serialize_run_warnings
from tz_ps_datawarehouse.run_store import RunFilter, RunNameSpan, RunRequest

LIVE_STATUSES = [status.value for status in JobStatus if not status.is_terminal]

# Spans in one latest-run query. Each is written three times, twice to place a run and
# once to narrow the runs, and binds up to four values each time, so a batch stays under
# the 999 bound values the oldest SQLite build takes. test_run_statements.py holds it
# there.
SPANS_PER_QUERY = 60


class LatestRunQuery(NamedTuple):
    """``networks`` reads each row's ``network_place`` back as the network it belongs to."""

    statement: Select[Any]
    networks: tuple[NetworkKey, ...]


def _build_batches(
    spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]],
) -> Iterator[Mapping[NetworkKey, Sequence[RunNameSpan]]]:
    """A network with more spans than one batch holds is split across batches, so
    ``build_newest_run_rows`` decides which of its rows is the newest."""
    batch: dict[NetworkKey, list[RunNameSpan]] = {}
    held = 0
    for key, spans in spans_by_network.items():
        for span in spans:
            batch.setdefault(key, []).append(span)
            held += 1
            if held == SPANS_PER_QUERY:
                yield batch
                batch, held = {}, 0
    if batch:
        yield batch


def build_newest_run_rows(
    rows: Iterable[tuple[NetworkKey, Row[Any]]],
) -> dict[NetworkKey, Row[Any]]:
    """The row of greatest ``sequence`` for each network, which is its newest run. Each
    batch answers one row for each network whose spans it holds, and a network's spans can
    fall in two batches."""
    newest: dict[NetworkKey, Row[Any]] = {}
    for key, row in rows:
        held = newest.get(key)
        if held is None or row.sequence > held.sequence:
            newest[key] = row
    return newest


class NewRun(NamedTuple):
    run_id: str
    request: RunRequest
    idempotency_key: str | None


class RunClosing(NamedTuple):
    is_finished: bool
    output_version_id: VersionId | None
    measurements: RunMeasurements | None
    warnings: tuple[RunWarning, ...] = ()


class RunStatements:
    """``serialize_time`` answers a time in the form the database's time columns take. On
    SQLite that is UTC ``isoformat`` text, which orders as time only because every stamp
    is written that way."""

    def __init__(
        self, runs: Table, jobs: Table, serialize_time: Callable[[datetime], object]
    ) -> None:
        self._runs = runs
        self._jobs = jobs
        self._latest_job = jobs.alias("latest_job")
        self._serialize_time = serialize_time

    def _build_now(self) -> object:
        return self._serialize_time(datetime.now(UTC))

    def build_run_insert(self, run: NewRun) -> Insert:
        return self._runs.insert().values(
            run_id=run.run_id,
            **serialize_run_input(run.request.input),
            **serialize_run_target(run.request.target),
            solve_params_json=json.dumps(dict(run.request.solve_params)),
            method=run.request.method,
            created_at=self._build_now(),
            finished_at=None,
            idempotency_key=run.idempotency_key,
        )

    def build_job_insert(self, run_id: str, job_id: str) -> Insert:
        return self._jobs.insert().values(
            job_id=job_id,
            run_id=run_id,
            status=JobStatus.SUBMITTED.value,
            outcome_json=None,
            created_at=self._build_now(),
            started_at=None,
            finished_at=None,
            workflow_id=None,
        )

    def build_claimed_run_query(self, idempotency_key: str) -> Select[Any]:
        return select(self._runs).where(self._runs.c.idempotency_key == idempotency_key)

    def build_first_job_id_query(self, run_id: str) -> Select[Any]:
        jobs = self._jobs
        return (
            select(jobs.c.job_id).where(jobs.c.run_id == run_id).order_by(jobs.c.sequence).limit(1)
        )

    def build_run_query(self, run_id: str) -> Select[Any]:
        return select(self._runs).where(self._runs.c.run_id == run_id)

    def build_run_id_query(self, run_id: str) -> Select[Any]:
        return select(self._runs.c.run_id).where(self._runs.c.run_id == run_id)

    def build_job_query(self, job_id: str) -> Select[Any]:
        return select(self._jobs).where(self._jobs.c.job_id == job_id)

    def build_job_id_query(self, job_id: str) -> Select[Any]:
        return select(self._jobs.c.job_id).where(self._jobs.c.job_id == job_id)

    def build_latest_job_query(self, run_id: str) -> Select[Any]:
        jobs = self._jobs
        return select(jobs).where(jobs.c.run_id == run_id).order_by(jobs.c.sequence.desc()).limit(1)

    def build_jobs_query(self, run_id: str | None) -> Select[Any]:
        statement = select(self._jobs).order_by(self._jobs.c.sequence)
        if run_id is None:
            return statement
        return statement.where(self._jobs.c.run_id == run_id)

    def build_pending_dispatches_query(self) -> Select[Any]:
        jobs = self._jobs
        return select(jobs).where(jobs.c.status.in_(LIVE_STATUSES)).order_by(jobs.c.sequence)

    def build_run_view_query(self, run_id: str) -> Select[Any]:
        query = self.build_runs_with_their_latest_job_query(None)
        return query.where(self._runs.c.run_id == run_id)

    def build_runs_with_their_latest_job_query(self, filter: RunFilter | None) -> Select[Any]:
        """Only the job columns ``build_attempt`` reads are selected, and the job's times
        under labels of their own: ``created_at``, ``finished_at`` and ``sequence`` are
        named by both tables, and a row cannot answer for two."""
        runs, latest_job = self._runs, self._latest_job
        return (
            select(
                runs,
                latest_job.c.job_id,
                latest_job.c.status,
                latest_job.c.outcome_json,
                latest_job.c.workflow_id,
                latest_job.c.started_at.label("job_started_at"),
                latest_job.c.finished_at.label("job_finished_at"),
            )
            # The correlated subquery names the jobs table as well, so the left side is
            # stated rather than inferred.
            .select_from(runs)
            .join(
                latest_job, latest_job.c.job_id == self._build_latest_job_query(self._jobs.c.job_id)
            )
            .where(*self._build_columns_naming(filter))
            .order_by(runs.c.sequence.desc())
        )

    def build_latest_run_queries(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> list[LatestRunQuery]:
        """A query for each batch of ``SPANS_PER_QUERY`` spans, together holding the newest
        run inside each network's spans.

        Each row carries ``network_place``, the position in the query's ``networks`` of the
        network whose spans the run falls inside. The window partitions on that place
        rather than on the name the run was submitted under, because a rename frees a name
        for a new network, so one name's runs can belong to two of them.

        The spans are written three times, twice to place each run and once to narrow the
        runs, so a batch's size is what keeps the bound values under the fewest a driver
        takes.
        """
        batches = _build_batches(spans_by_network)
        return [self._build_latest_run_query(batch) for batch in batches]

    def _build_latest_run_query(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> LatestRunQuery:
        networks = tuple(spans_by_network)
        place = case(
            *(
                (
                    or_(
                        false(),
                        *(self._build_columns_inside(span) for span in spans_by_network[key]),
                    ),
                    at,
                )
                for at, key in enumerate(networks)
            ),
            else_=None,
        ).label("network_place")
        inside = or_(
            false(),
            *(
                self._build_columns_inside(span)
                for spans in spans_by_network.values()
                for span in spans
            ),
        )
        newest = (
            func.row_number()
            .over(partition_by=[place], order_by=self._runs.c.sequence.desc())
            .label("place_under_its_network")
        )
        matching = (
            self.build_runs_with_their_latest_job_query(None)
            .add_columns(place, newest)
            .where(inside)
            .subquery("matching_run")
        )
        statement = select(matching).where(
            matching.c.place_under_its_network == 1, matching.c.network_place.is_not(None)
        )
        return LatestRunQuery(statement=statement, networks=networks)

    def build_run_count_query(self, filter: RunFilter | None) -> Select[Any]:
        runs = self._runs
        return select(func.count()).select_from(runs).where(*self._build_columns_naming(filter))

    def build_job_start(self, job_id: str) -> Update:
        # A redelivered 'started' must not move the time the job first started.
        started_at = func.coalesce(self._jobs.c.started_at, self._build_now())
        running = {"status": JobStatus.RUNNING.value, "started_at": started_at}
        return self.build_job_advance(job_id, running)

    def build_job_advance(
        self, job_id: str, values: dict[str, Any], *guards: ColumnElement[bool]
    ) -> Update:
        jobs = self._jobs
        return (
            jobs.update()
            .where(jobs.c.job_id == job_id, jobs.c.status.in_(LIVE_STATUSES), *guards)
            .values(**values)
        )

    def build_publish_mark(self, job_id: str) -> Update:
        """Keeps the first time, so a replayed publish does not move it."""
        started = func.coalesce(self._jobs.c.version_write_started_at, self._build_now())
        return self.build_job_advance(job_id, {"version_write_started_at": started})

    def build_job_cancel(self, job_id: str) -> Update:
        """Refused once the job began to publish, so a cancelled run never has a result
        version."""
        cancelled = {
            "status": JobStatus.CANCELLED.value,
            "outcome_json": Outcome.build_cancelled().model_dump_json(),
            "finished_at": self._build_now(),
        }
        publishing = self._jobs.c.version_write_started_at
        return self.build_job_advance(job_id, cancelled, publishing.is_(None))

    def build_dispatch_claim(self, job_id: str, workflow_id: str) -> Update:
        jobs = self._jobs
        return (
            jobs.update()
            .where(
                jobs.c.job_id == job_id,
                jobs.c.status.in_(LIVE_STATUSES),
                jobs.c.workflow_id.is_(None),
            )
            .values(workflow_id=workflow_id)
        )

    def build_run_close(self, job_id: str, closing: RunClosing) -> Update:
        """One statement, so the run is stamped in the same transaction as the outcome.

        Only a success stamps ``finished_at``, but either outcome names the version it
        authored, because a failed run writes one too to carry its status. An attempt that
        authored none writes NULL rather than skipping the column: leaving it would report
        a later attempt's results as the version an earlier, failed one wrote. The
        measurements and warnings are written the same way, but only a success's are kept.
        """
        runs, jobs = self._runs, self._jobs
        is_finished, output_version_id = closing.is_finished, closing.output_version_id
        values: dict[str, Any] = {
            "output_version_id": None if output_version_id is None else str(output_version_id),
            **_serialize_measurements(closing.measurements if is_finished else None),
            "warnings": serialize_run_warnings(closing.warnings if is_finished else ()),
        }
        if is_finished:
            values["finished_at"] = self._build_now()
        run_of_job = select(jobs.c.run_id).where(jobs.c.job_id == job_id).scalar_subquery()
        return (
            runs.update()
            .where(runs.c.run_id == run_of_job, runs.c.finished_at.is_(None))
            .values(**values)
        )

    def _build_latest_job_query(self, column: ColumnElement[Any]) -> ScalarSelect[Any]:
        """``column`` of the highest-sequence job of whichever runs row encloses this."""
        jobs = self._jobs
        return (
            select(column)
            .where(jobs.c.run_id == self._runs.c.run_id)
            .order_by(jobs.c.sequence.desc())
            .limit(1)
            .scalar_subquery()
        )

    def _build_columns_naming(self, filter: RunFilter | None) -> list[ColumnElement[bool]]:
        """A field left None is skipped rather than compared: a predicate for None renders
        as IS NULL, which would match only the runs that read a handover."""
        if filter is None:
            return []
        runs = self._runs
        named = {
            runs.c.network_project: filter.project,
            runs.c.network_name: filter.network,
            runs.c.network_version_id: filter.version_id,
        }
        columns = [column == value for column, value in named.items() if value is not None]
        if filter.spans is not None:
            inside = (self._build_columns_inside(span) for span in filter.spans)
            columns.append(or_(false(), *inside))
        if filter.is_in_flight:
            # A subquery, not the latest_job join: the count query has no such join.
            latest_status = self._build_latest_job_query(self._jobs.c.status)
            columns.append(latest_status.in_(LIVE_STATUSES))
        return columns

    def _build_columns_inside(self, span: RunNameSpan) -> ColumnElement[bool]:
        runs = self._runs
        columns = [runs.c.network_project == span.project]
        if span.network is not None:
            columns.append(runs.c.network_name == span.network)
        if span.created_from is not None:
            columns.append(runs.c.created_at >= self._serialize_time(span.created_from))
        if span.created_before is not None:
            columns.append(runs.c.created_at < self._serialize_time(span.created_before))
        return and_(*columns)


def _serialize_measurements(measurements: RunMeasurements | None) -> dict[str, Any]:
    if measurements is None:
        return {"objective": None, "solve_seconds": None}
    objective = measurements.objective
    return {
        "objective": None if objective is None else str(objective),
        "solve_seconds": measurements.solve_seconds,
    }
