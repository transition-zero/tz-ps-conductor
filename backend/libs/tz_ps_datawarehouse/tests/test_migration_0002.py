"""Revision 0002 splits a run from its jobs, so it has to carry what the jobs table
held before it: which network the solve was for, and its idempotency claim.
"""

from __future__ import annotations

import json

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import FailureReason

_PINNED = {"project": "acme", "name": "baseline", "version_id": "v1"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _job_at_0001(database_url: str, **columns: str | None) -> None:
    """A jobs row as it looked before runs existed."""
    command.upgrade(_configuration(database_url), "0001")
    values = {
        "job_id": "job-1",
        "status": "succeeded",
        # Pinned, so revision 0011 keeps the run.
        "network_json": json.dumps(_PINNED),
        "idempotency_key": None,
        "created_at": "2020-01-01T00:00:00+00:00",
        "outcome_json": None,
        **columns,
    }
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO jobs "
                "(job_id, status, network_json, idempotency_key, created_at, outcome_json) "
                "VALUES (:job_id, :status, :network_json, :idempotency_key, :created_at, "
                ":outcome_json)"
            ),
            values,
        )


def _runs(database_url: str) -> list[dict[str, object]]:
    with create_engine(database_url).connect() as connection:
        return [dict(row) for row in connection.execute(text("SELECT * FROM runs")).mappings()]


def test_an_existing_job_becomes_one_run_it_attempts(database_url: str) -> None:
    _job_at_0001(database_url, network_json=json.dumps(_PINNED))

    job = SqliteRunStore(database_url).get_job("job-1")

    assert [run["run_id"] for run in _runs(database_url)] == [job.run_id]


def test_the_network_the_job_recorded_moves_to_its_run(database_url: str) -> None:
    _job_at_0001(database_url, network_json=json.dumps(_PINNED))

    SqliteRunStore(database_url)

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

    # Not to head: revision 0011 deletes a run with no network.
    command.upgrade(_configuration(database_url), "0002")

    assert _runs(database_url)[0]["network_project"] is None


def test_the_idempotency_claim_moves_to_the_run(database_url: str) -> None:
    _job_at_0001(database_url, idempotency_key="retry-me")

    SqliteRunStore(database_url)

    assert _runs(database_url)[0]["idempotency_key"] == "retry-me"


def test_the_run_keeps_the_time_the_job_was_created(database_url: str) -> None:
    _job_at_0001(database_url)

    SqliteRunStore(database_url)

    assert _runs(database_url)[0]["created_at"] == "2020-01-01T00:00:00+00:00"


def test_a_migrated_run_has_not_finished(database_url: str) -> None:
    """Results lived in memory before this revision, so a job that succeeded then has
    none to answer with now."""
    _job_at_0001(database_url, status="succeeded")

    SqliteRunStore(database_url)

    assert _runs(database_url)[0]["finished_at"] is None


def test_a_failure_recorded_at_0001_keeps_its_reason(database_url: str) -> None:
    """0001 wrote a ``result_ref`` key on every outcome, and the current Outcome forbids
    an unknown field: an outcome that kept it would read as absent and the reason the
    solve failed would be lost."""
    _job_at_0001(
        database_url,
        status="failed",
        outcome_json=json.dumps(
            {
                "is_success": False,
                "result_ref": None,
                "failure_reason": "infeasible",
                "detail": "no feasible dispatch",
            }
        ),
    )

    outcome = SqliteRunStore(database_url).get_job("job-1").outcome

    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_a_success_recorded_at_0001_still_reads_as_a_success(database_url: str) -> None:
    _job_at_0001(
        database_url,
        outcome_json=json.dumps(
            {
                "is_success": True,
                "result_ref": {"key": "run-1"},
                "failure_reason": None,
                "detail": None,
            }
        ),
    )

    outcome = SqliteRunStore(database_url).get_job("job-1").outcome

    assert outcome is not None
    assert outcome.is_success


def test_the_downgrade_refuses_before_it_changes_anything(database_url: str) -> None:
    """The 0001 schema holds one row per solve, so a downgrade would drop every attempt
    but one."""
    _job_at_0001(database_url, network_json=json.dumps(_PINNED))
    SqliteRunStore(database_url)

    with pytest.raises(NotImplementedError):
        command.downgrade(_configuration(database_url), "0001")

    assert len(_runs(database_url)) == 1
