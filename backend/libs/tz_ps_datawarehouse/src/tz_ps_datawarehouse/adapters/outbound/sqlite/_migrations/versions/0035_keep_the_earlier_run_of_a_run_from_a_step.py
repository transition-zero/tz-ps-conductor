"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0035
Revises: 0034
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("from_run_id", sa.String(), nullable=True))
        batch.add_column(sa.Column("from_step_key", sa.String(), nullable=True))
        batch.create_index("ix_workflow_runs_from_run", ["from_run_id"])
    with op.batch_alter_table("workflow_steps") as batch:
        batch.add_column(sa.Column("reused_from_run_id", sa.String(), nullable=True))
        batch.create_index("ix_workflow_steps_reused_from", ["reused_from_run_id"])


def downgrade() -> None:
    with op.batch_alter_table("workflow_steps") as batch:
        batch.drop_index("ix_workflow_steps_reused_from")
        batch.drop_column("reused_from_run_id")
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_index("ix_workflow_runs_from_run")
        batch.drop_column("from_step_key")
        batch.drop_column("from_run_id")
