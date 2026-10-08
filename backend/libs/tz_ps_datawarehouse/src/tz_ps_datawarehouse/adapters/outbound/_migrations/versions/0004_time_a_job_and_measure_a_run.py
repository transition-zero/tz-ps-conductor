"""time a job and measure a run

Revision ID: 0004
Revises: 0003

A job finished before this revision recorded no start, and only a success recorded when
it finished, on its run. That time is copied onto the run's succeeded jobs; every other
time, and every run's objective and solve time, stays null.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("jobs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("started_at", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("finished_at", sa.String(), nullable=True))

    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("objective", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("solve_seconds", sa.Float(), nullable=True))

    op.execute(
        "UPDATE jobs SET finished_at = "
        "(SELECT runs.finished_at FROM runs WHERE runs.run_id = jobs.run_id) "
        "WHERE status = 'succeeded'"
    )


def downgrade() -> None:
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.drop_column("solve_seconds")
        batch_op.drop_column("objective")

    with op.batch_alter_table("jobs", schema=None) as batch_op:
        batch_op.drop_column("finished_at")
        batch_op.drop_column("started_at")
