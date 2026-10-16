"""The steps here share ``lifecycle_context`` with api_lifecycle.py and keep only the runs a
scenario wrote straight into an old database in ``run_details_context``."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from pytest_bdd import given, parsers, then, when
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    FailureReason,
    Job,
    Outcome,
    RecordResult,
    Run,
    RunMeasurements,
    RunView,
    SeriesIdentity,
    VersionId,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_client import SNAPSHOT, get
from tests.steps.api_lifecycle import (
    LifecycleContext,
    SolvedResult,
    _body,
    _client,
    _refusing,
    _start_with_solver,
)

# The last revision before runs kept their times, so a row written at it is one that
# predates the change.
_REVISION_BEFORE_TIMES = "0003"

_RECORDED_AT = "2020-01-01T00:00:00+00:00"
_RECORDED_FINISHED_AT = "2020-01-01T00:05:00+00:00"
_RECORDED_ERROR = "no feasible dispatch"


@dataclass
class RunDetailsContext:
    by_label: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def run_details_context() -> RunDetailsContext:
    return RunDetailsContext()


def _parse_objective(value: str) -> float | str:
    return value if value in ("Infinity", "-Infinity", "NaN") else float(value)


def _reporting_measurements(objective: float | str, seconds: float | int) -> SolvedResult:
    def _write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata={OBJECTIVE: objective, SOLVE_TIME: seconds},
            timesteps=(SNAPSHOT,),
            series={SeriesIdentity("Generator", "gas", "p"): (30.0,)},
        )

    return _write


@given(
    parsers.parse(
        'a running API whose solver reports an objective of "{objective}" in {seconds:g} seconds'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    objective: str,
    seconds: float,
) -> None:
    solved = _reporting_measurements(_parse_objective(objective), seconds)
    _start_with_solver(lifecycle_context, run_store, solved)


@given("a running API whose solver reports a solve time too large for a float")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    solved = _reporting_measurements(1500.0, 10**400)
    _start_with_solver(lifecycle_context, run_store, solved)


@given("a running API whose solver is not installed")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    solved = _reporting_measurements(1500.0, 1.0)
    _start_with_solver(lifecycle_context, run_store, solved, is_provisioned=False)


class _OutcomeAfterTheNextRead(SqliteRunStore):
    """Holds each outcome back until a run read has answered, so the outcome is recorded
    between that read and the next one."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self._held: list[Callable[[], RecordResult]] = []

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        record = partial(
            super().record_outcome,
            job_id,
            outcome,
            output_version_id=output_version_id,
            measurements=measurements,
        )
        self._held.append(record)
        return RecordResult.APPLIED

    def get(self, run_id: str) -> Run:
        run = super().get(run_id)
        self._record_the_held_outcomes()
        return run

    def get_latest_job(self, run_id: str) -> Job:
        attempt = super().get_latest_job(run_id)
        self._record_the_held_outcomes()
        return attempt

    def get_view(self, run_id: str) -> RunView:
        view = super().get_view(run_id)
        self._record_the_held_outcomes()
        return view

    def _record_the_held_outcomes(self) -> None:
        while self._held:
            self._held.pop(0)()


@given(
    "a running API whose solver reports an objective of 1500.0 in 2.5 seconds, on a run "
    "store that records each outcome just after a run read answers"
)
def _(lifecycle_context: LifecycleContext, tmp_path: Path) -> None:
    store = _OutcomeAfterTheNextRead(f"sqlite:///{tmp_path / 'outcome-after-a-read.sqlite'}")
    _start_with_solver(lifecycle_context, store, _reporting_measurements(1500.0, 2.5))


@given("a running API on a run store holding runs recorded before runs kept their times")
def _(
    lifecycle_context: LifecycleContext,
    run_details_context: RunDetailsContext,
    tmp_path: Path,
) -> None:
    database_url = f"sqlite:///{tmp_path / 'before-times.sqlite'}"
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(configuration, _REVISION_BEFORE_TIMES)
    with create_engine(database_url).begin() as connection:
        _insert_old_run(connection, "succeeded", _RECORDED_FINISHED_AT, Outcome.build_success())
        _insert_old_run(
            connection,
            "failed",
            None,
            Outcome.build_failure(FailureReason.INFEASIBLE, _RECORDED_ERROR),
        )
    run_details_context.by_label = {"succeeded": "before-succeeded", "failed": "before-failed"}
    store = SqliteRunStore(database_url)
    _start_with_solver(lifecycle_context, store, _refusing(FailureReason.INFEASIBLE))


def _insert_old_run(
    connection: Any, status: str, finished_at: str | None, outcome: Outcome
) -> None:
    run_id = f"before-{status}"
    connection.execute(
        text(
            "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
            "solve_params_json, created_at, finished_at) "
            "VALUES (:run_id, 'acme', 'baseline', 'v1', '{}', :created_at, :finished_at)"
        ),
        {"run_id": run_id, "created_at": _RECORDED_AT, "finished_at": finished_at},
    )
    connection.execute(
        text(
            "INSERT INTO jobs (job_id, run_id, status, outcome_json, created_at, workflow_id) "
            "VALUES (:job_id, :run_id, :status, :outcome_json, :created_at, 'workflow')"
        ),
        {
            "job_id": f"job-{status}",
            "run_id": run_id,
            "status": status,
            "outcome_json": outcome.model_dump_json(),
            "created_at": _RECORDED_AT,
        },
    )


@when(parsers.parse('the run recorded as "{label}" is fetched'))
def _(
    lifecycle_context: LifecycleContext, run_details_context: RunDetailsContext, label: str
) -> None:
    run_id = run_details_context.by_label[label]
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}")


def _time(run: dict[str, Any], name: str) -> datetime | None:
    value = run[name]
    return None if value is None else datetime.fromisoformat(value)


@then("the run was submitted, started and finished in that order")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    submitted, started, finished = (
        _time(run, name) for name in ("submitted_at", "started_at", "finished_at")
    )
    assert submitted is not None and started is not None and finished is not None, run
    assert submitted <= started <= finished, run


@then("the run was submitted and finished, and never started")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    submitted, finished = _time(run, "submitted_at"), _time(run, "finished_at")
    assert submitted is not None and finished is not None, run
    assert submitted <= finished, run
    assert run["started_at"] is None, run


@then("the run reports the times it was recorded with, and no start")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert _time(run, "submitted_at") == datetime.fromisoformat(_RECORDED_AT), run
    assert _time(run, "finished_at") == datetime.fromisoformat(_RECORDED_FINISHED_AT), run
    assert run["started_at"] is None, run


@then("the run reports no start and no finish")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert _time(run, "submitted_at") == datetime.fromisoformat(_RECORDED_AT), run
    assert (run["started_at"], run["finished_at"]) == (None, None), run


@then(
    parsers.parse(
        "the run reports an objective of {objective:g} and a solve time of {seconds:g} seconds"
    )
)
def _(lifecycle_context: LifecycleContext, objective: float, seconds: float) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (objective, seconds), run


@then(parsers.parse('the run reports an objective of "{sentinel}"'))
def _(lifecycle_context: LifecycleContext, sentinel: str) -> None:
    run = _body(lifecycle_context)
    assert run["objective"] == sentinel, run


@then("the submission reads the run as running")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert run["status"] == "running", run


@then("the run reports no objective and no solve time")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (None, None), run


@then("the run reports no failure reason")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["failure_reason"], run["error"]) == (None, None), run


@then(parsers.parse('the run reports failure reason "{reason}" and error "{error}"'))
def _(lifecycle_context: LifecycleContext, reason: str, error: str) -> None:
    run = _body(lifecycle_context)
    assert (run["failure_reason"], run["error"]) == (reason, error), run


@then("the run is listed as it reads")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    network = run["network"]
    listing = get(
        _client(lifecycle_context),
        f"/api/runs?project={network['project']}&network={network['name']}",
    ).json()
    assert [item for item in listing["items"] if item["id"] == run["id"]] == [run], listing
