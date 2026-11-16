"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0021
Revises: 0020
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("from_run_id", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("from_step_key", sa.Text(), nullable=True))
    op.add_column("workflow_steps", sa.Column("reused_from_run_id", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_steps", "reused_from_run_id")
    op.drop_column("workflow_runs", "from_step_key")
    op.drop_column("workflow_runs", "from_run_id")
