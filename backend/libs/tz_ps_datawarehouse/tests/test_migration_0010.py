from __future__ import annotations

import json

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import FailureReason, JobStatus, Outcome


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _job_at_0009(database_url: str, status: str, outcome_json: str) -> None:
    command.upgrade(_configuration(database_url), "0009")
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, run_id, status, created_at, outcome_json) "
                "VALUES ('job-1', 'run-1', :status, '2020-01-01T00:00:00+00:00', :outcome_json)"
            ),
            {"status": status, "outcome_json": outcome_json},
        )


def _read_stored_outcome(database_url: str) -> dict[str, object]:
    with create_engine(database_url).connect() as connection:
        stored = connection.execute(text("SELECT outcome_json FROM jobs")).scalar_one()
    return dict(json.loads(stored))


@pytest.mark.parametrize(
    ("status", "stored", "outcome"),
    [
        ("succeeded", {"is_success": True}, Outcome.build_success()),
        (
            "failed",
            {"is_success": False, "failure_reason": "infeasible", "detail": "no dispatch"},
            Outcome.build_failure(FailureReason.INFEASIBLE, detail="no dispatch"),
        ),
    ],
)
def test_an_outcome_stored_as_a_success_flag_reads_as_its_status(
    database_url: str, status: str, stored: dict[str, object], outcome: Outcome
) -> None:
    _job_at_0009(database_url, status, json.dumps(stored))

    assert SqliteRunStore(database_url).get_job("job-1").outcome == outcome


def test_an_outcome_that_is_not_json_is_left_as_it_was(database_url: str) -> None:
    _job_at_0009(database_url, "failed", "not json")

    job = SqliteRunStore(database_url).get_job("job-1")

    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.UNKNOWN


def test_the_downgrade_stores_the_success_flag_again(database_url: str) -> None:
    _job_at_0009(database_url, "succeeded", json.dumps({"is_success": True}))
    SqliteRunStore(database_url)

    command.downgrade(_configuration(database_url), "0009")

    assert _read_stored_outcome(database_url) == {"is_success": True}


def test_the_downgrade_stores_a_cancelled_job_as_failed(database_url: str) -> None:
    # Arrange
    _job_at_0009(database_url, "running", json.dumps(None))
    SqliteRunStore(database_url).mark_cancelled("job-1")

    # Act
    command.downgrade(_configuration(database_url), "0009")

    # Assert
    with create_engine(database_url).connect() as connection:
        status = connection.execute(text("SELECT status FROM jobs")).scalar_one()
    assert status == "failed"
