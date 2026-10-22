"""give a run an input and a target

Revision ID: 0010
Revises: 0009

A run before this revision solved a stored version into a new version, so it gets those
two kinds. A run that named no network had no readable result: it is deleted, with its
jobs, its log lines and its log restarts. A downgrade cannot bring those back.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

_RUNS_WITH_NO_NETWORK = "SELECT run_id FROM runs WHERE network_project IS NULL"

_JOBS_OF_RUNS_WITH_NO_NETWORK = f"SELECT job_id FROM jobs WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})"


def upgrade() -> None:
    _delete_the_runs_with_no_network()
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("input_kind", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("input_framework", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("input_topology_key", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("input_series_key", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("target_kind", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("target_topology_key", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("target_series_key", sa.String(), nullable=True))

    op.execute("UPDATE runs SET input_kind = 'stored-version', target_kind = 'new-version'")

    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.alter_column("input_kind", existing_type=sa.String(), nullable=False)
        batch_op.alter_column("target_kind", existing_type=sa.String(), nullable=False)


def _delete_the_runs_with_no_network() -> None:
    op.execute(f"DELETE FROM run_log_restarts WHERE job_id IN ({_JOBS_OF_RUNS_WITH_NO_NETWORK})")
    op.execute(f"DELETE FROM run_log_lines WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})")
    op.execute(f"DELETE FROM jobs WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})")
    op.execute("DELETE FROM runs WHERE network_project IS NULL")


def downgrade() -> None:
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.drop_column("target_series_key")
        batch_op.drop_column("target_topology_key")
        batch_op.drop_column("target_kind")
        batch_op.drop_column("input_series_key")
        batch_op.drop_column("input_topology_key")
        batch_op.drop_column("input_framework")
        batch_op.drop_column("input_kind")
