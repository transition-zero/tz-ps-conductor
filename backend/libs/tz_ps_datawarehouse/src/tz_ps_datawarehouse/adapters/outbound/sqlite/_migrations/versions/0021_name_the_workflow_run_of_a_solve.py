"""name the workflow run of a solve

Revision ID: 0021
Revises: 0020

A run stored before this revision names no workflow run, and reads as naming none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.add_column(sa.Column("workflow_run_id", sa.String(), nullable=True))
    op.create_index("ix_runs_workflow_run", "runs", ["workflow_run_id"])


def downgrade() -> None:
    op.drop_index("ix_runs_workflow_run", table_name="runs")
    with op.batch_alter_table("runs") as batch:
        batch.drop_column("workflow_run_id")
