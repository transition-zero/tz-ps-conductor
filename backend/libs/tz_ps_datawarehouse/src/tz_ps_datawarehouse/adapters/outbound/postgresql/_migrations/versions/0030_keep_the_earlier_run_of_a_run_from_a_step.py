"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0030
Revises: 0029
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("from_run_id", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("from_step_key", sa.Text(), nullable=True))
    op.add_column("workflow_steps", sa.Column("reused_from_run_id", sa.Text(), nullable=True))
    op.create_index("ix_workflow_steps_reused_from", "workflow_steps", ["reused_from_run_id"])
    op.create_index("ix_workflow_runs_from_run", "workflow_runs", ["from_run_id"])


def downgrade() -> None:
    op.drop_index("ix_workflow_runs_from_run", table_name="workflow_runs")
    op.drop_index("ix_workflow_steps_reused_from", table_name="workflow_steps")
    op.drop_column("workflow_steps", "reused_from_run_id")
    op.drop_column("workflow_runs", "from_step_key")
    op.drop_column("workflow_runs", "from_run_id")
