"""delete the step outputs of a run that nobody used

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
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("outputs_used_at", sa.String(), nullable=True))
        batch.add_column(sa.Column("outputs_deleted_at", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("outputs_deleted_at")
        batch.drop_column("outputs_used_at")
