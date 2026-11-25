"""A run store held at the last revision before runs kept their times.

The column lists below are the ones the ``runs`` and ``jobs`` tables had at that revision,
so no shipped code can write these rows.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from tz_ps_models import NetworkRef, Outcome
from tz_ps_testing.run_store_revisions import migrate_run_store_to

_REVISION_BEFORE_RUN_TIMES = "0003"


@dataclass(frozen=True)
class RunBeforeRunTimes:
    run_id: str
    job_id: str
    status: str
    outcome: Outcome
    network: NetworkRef
    created_at: str
    finished_at: str | None


def write_runs_before_run_times(database: Path, runs: Sequence[RunBeforeRunTimes]) -> None:
    _migrate_to_before_run_times(database)
    with closing(sqlite3.connect(database)) as connection, connection:
        for run in runs:
            _create_run(connection, run)
            _create_job(connection, run)


def _migrate_to_before_run_times(database: Path) -> None:
    # `URL.create`, not a url string: it takes the path as it is.
    engine = create_engine(URL.create("sqlite", database=str(database)))
    try:
        migrate_run_store_to(engine, _REVISION_BEFORE_RUN_TIMES)
    finally:
        engine.dispose()


def _create_run(connection: sqlite3.Connection, run: RunBeforeRunTimes) -> None:
    connection.execute(
        "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
        "solve_params_json, created_at, finished_at) VALUES (?, ?, ?, ?, '{}', ?, ?)",
        (
            run.run_id,
            run.network.project,
            run.network.name,
            run.network.version_id,
            run.created_at,
            run.finished_at,
        ),
    )


def _create_job(connection: sqlite3.Connection, run: RunBeforeRunTimes) -> None:
    connection.execute(
        "INSERT INTO jobs (job_id, run_id, status, outcome_json, created_at, workflow_id) "
        "VALUES (?, ?, ?, ?, ?, 'workflow')",
        (run.job_id, run.run_id, run.status, run.outcome.model_dump_json(), run.created_at),
    )
