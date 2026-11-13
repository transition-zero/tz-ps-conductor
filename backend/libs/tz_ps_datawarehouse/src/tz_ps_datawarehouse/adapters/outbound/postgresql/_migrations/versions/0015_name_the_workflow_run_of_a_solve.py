"""name the workflow run of a solve

Revision ID: 0015
Revises: 0014

A run stored before this revision names no workflow run, and reads as naming none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

_INDEX = "ix_runs_workflow_run_id"


def upgrade() -> None:
    op.add_column("runs", sa.Column("workflow_run_id", sa.Text(), nullable=True))
    op.create_index(_INDEX, "runs", ["workflow_run_id"])


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="runs")
    op.drop_column("runs", "workflow_run_id")
