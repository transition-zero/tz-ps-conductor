"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0020
Revises: 0019
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("from_run_id", sa.String(), nullable=True))
        batch.add_column(sa.Column("from_step_key", sa.String(), nullable=True))
    with op.batch_alter_table("workflow_steps") as batch:
        batch.add_column(sa.Column("reused_from_run_id", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("workflow_steps") as batch:
        batch.drop_column("reused_from_run_id")
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("from_step_key")
        batch.drop_column("from_run_id")
