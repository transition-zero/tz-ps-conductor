"""split a run from its jobs

Revision ID: 0002
Revises: 0001

Results lived in memory before this revision, so a job that succeeded under 0001 gets a
run with no stored results and no ``finished_at``. An operator upgrading a live database
cannot read the results of an earlier solve back, whatever the job says. Each stored
outcome loses its ``result_ref`` for the same reason: it named those results.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def _build_jobs_before_the_drop(*, with_run_id: bool) -> sa.Table:
    """The jobs table as 0001 left it, optionally with the run_id this revision adds.

    Batch mode recreates the table, and passing the schema explicitly is what stops it
    depending on how SQLite reflects the unnamed unique constraints 0001 created.
    """
    added = [sa.Column("run_id", sa.String(), nullable=True)] if with_run_id else []
    return sa.Table(
        "jobs",
        sa.MetaData(),
        sa.Column("sequence", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("job_id", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("outcome_json", sa.Text(), nullable=True),
        sa.Column("network_json", sa.Text(), nullable=True),
        sa.Column("idempotency_key", sa.String(), nullable=True),
        sa.Column("created_at", sa.String(), nullable=False),
        sa.Column("workflow_id", sa.String(), nullable=True),
        *added,
        sa.PrimaryKeyConstraint("sequence"),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("job_id"),
    )


def upgrade() -> None:
    op.create_table(
        "runs",
        sa.Column("sequence", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("run_id", sa.String(), nullable=False),
        sa.Column("network_project", sa.String(), nullable=True),
        sa.Column("network_name", sa.String(), nullable=True),
        sa.Column("network_version_id", sa.String(), nullable=True),
        sa.Column("solve_params_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(), nullable=False),
        sa.Column("finished_at", sa.String(), nullable=True),
        sa.Column("idempotency_key", sa.String(), nullable=True),
        sa.PrimaryKeyConstraint("sequence"),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("run_id"),
    )
    op.create_index("ix_runs_network", "runs", ["network_project", "network_name"])
    with op.batch_alter_table(
        "jobs", copy_from=_build_jobs_before_the_drop(with_run_id=False)
    ) as batch:
        batch.add_column(sa.Column("run_id", sa.String(), nullable=True))
    _create_a_run_per_job()
    with op.batch_alter_table(
        "jobs", copy_from=_build_jobs_before_the_drop(with_run_id=True)
    ) as batch:
        batch.alter_column("run_id", existing_type=sa.String(), nullable=False)
        batch.drop_column("network_json")
        batch.drop_column("idempotency_key")
    op.create_index("ix_jobs_run_id", "jobs", ["run_id"])


def _create_a_run_per_job() -> None:
    """One run per existing job: before this revision a job was both the solve asked
    for and the one attempt at it."""
    connection = op.get_bind()
    jobs = connection.execute(
        sa.text("SELECT job_id, network_json, idempotency_key, created_at, outcome_json FROM jobs")
    ).fetchall()
    for job in jobs:
        _create_run_from_job(connection, job)


def _create_run_from_job(connection: sa.Connection, job: sa.Row[Any]) -> None:
    run_id = uuid.uuid4().hex
    connection.execute(
        sa.text(
            "INSERT INTO runs (run_id, network_project, network_name, "
            "network_version_id, solve_params_json, created_at, idempotency_key) "
            "VALUES (:run_id, :project, :name, :version_id, '{}', :created_at, :key)"
        ),
        {
            "run_id": run_id,
            **_parse_network_columns(job.network_json),
            "created_at": job.created_at,
            "key": job.idempotency_key,
        },
    )
    connection.execute(
        sa.text("UPDATE jobs SET run_id = :run_id, outcome_json = :outcome WHERE job_id = :job_id"),
        {
            "run_id": run_id,
            "outcome": _build_outcome_without_result_reference(job.outcome_json),
            "job_id": job.job_id,
        },
    )


def _build_outcome_without_result_reference(outcome_json: str | None) -> str | None:
    """0001 wrote a ``result_ref`` key on every outcome and the current Outcome forbids
    an unknown field, so an outcome that kept it would read as absent."""
    if outcome_json is None:
        return None
    try:
        stored = json.loads(outcome_json)
    except json.JSONDecodeError:
        return outcome_json
    if not isinstance(stored, dict):
        return outcome_json
    return json.dumps({key: value for key, value in stored.items() if key != "result_ref"})


def _parse_network_columns(network_json: str | None) -> dict[str, str | None]:
    """A ref this revision cannot parse becomes no ref: the alternative is failing the
    upgrade over one unreadable row."""
    empty: dict[str, str | None] = {"project": None, "name": None, "version_id": None}
    if network_json is None:
        return empty
    try:
        stored = json.loads(network_json)
    except json.JSONDecodeError:
        return empty
    if not isinstance(stored, dict) or stored.get("version_id") is None:
        # A run must pin the version its results answer for, and an unpinned ref
        # cannot be turned into one after the fact.
        return empty
    return {key: stored.get(key) for key in empty}


def downgrade() -> None:
    # Raised before anything is changed: the 0001 schema holds one row per solve, so a
    # run with more than one attempt has no shape to be written back to.
    raise NotImplementedError(
        "0002 cannot be downgraded: the jobs table it replaced holds one row per solve, "
        "so a run with more than one attempt would lose every attempt but one"
    )
