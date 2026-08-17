"""Revision 0002 splits a run from its jobs, so it has to carry what the jobs table
held before it: which network the solve was for, and its idempotency claim.
"""

from __future__ import annotations

import json

from alembic import command
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import JobId

_PINNED = {"project": "acme", "name": "baseline", "version_id": "v1"}


def _job_at_0001(database_url: str, **columns: str | None) -> None:
    """A jobs row as it looked before runs existed."""
    configuration = migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(configuration, "0001")
    values = {
        "job_id": "job-1",
        "status": "succeeded",
        "network_json": None,
        "idempotency_key": None,
        "created_at": "2020-01-01T00:00:00+00:00",
        **columns,
    }
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, status, network_json, idempotency_key, created_at) "
                "VALUES (:job_id, :status, :network_json, :idempotency_key, :created_at)"
            ),
            values,
        )


def _runs(database_url: str) -> list[dict[str, object]]:
    with create_engine(database_url).connect() as connection:
        return [dict(row) for row in connection.execute(text("SELECT * FROM runs")).mappings()]


def test_an_existing_job_becomes_one_run_it_attempts(database_url: str) -> None:
    _job_at_0001(database_url, network_json=json.dumps(_PINNED))

    job = SqliteJobStore(database_url).get(JobId("job-1"))

    assert [run["run_id"] for run in _runs(database_url)] == [job.run_id]


def test_the_network_the_job_recorded_moves_to_its_run(database_url: str) -> None:
    _job_at_0001(database_url, network_json=json.dumps(_PINNED))

    SqliteJobStore(database_url)

    run = _runs(database_url)[0]
    assert (run["network_project"], run["network_name"], run["network_version_id"]) == (
        "acme",
        "baseline",
        "v1",
    )


def test_a_network_at_no_version_is_dropped_rather_than_failing_the_upgrade(
    database_url: str,
) -> None:
    """Runs written before this revision could name a network at "latest", and which
    version that was cannot be worked out now."""
    _job_at_0001(database_url, network_json='{"project":"acme","name":"baseline"}')

    SqliteJobStore(database_url)

    assert _runs(database_url)[0]["network_project"] is None


def test_the_idempotency_claim_moves_to_the_run(database_url: str) -> None:
    _job_at_0001(database_url, idempotency_key="retry-me")

    SqliteJobStore(database_url)

    assert _runs(database_url)[0]["idempotency_key"] == "retry-me"


def test_the_run_keeps_the_time_the_job_was_created(database_url: str) -> None:
    _job_at_0001(database_url)

    SqliteJobStore(database_url)

    assert _runs(database_url)[0]["created_at"] == "2020-01-01T00:00:00+00:00"


def test_a_migrated_run_has_not_finished(database_url: str) -> None:
    """Results lived in memory before this revision, so a job that succeeded then has
    none to answer with now."""
    _job_at_0001(database_url, status="succeeded")

    SqliteJobStore(database_url)

    assert _runs(database_url)[0]["finished_at"] is None
