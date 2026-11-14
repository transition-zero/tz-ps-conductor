"""claim a workflow run's idempotency key

Revision ID: 0022
Revises: 0021
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

_INDEX = "ux_workflow_runs_idempotency_key"


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("idempotency_key", sa.String(), nullable=True))
    op.create_index(_INDEX, "workflow_runs", ["idempotency_key"], unique=True)


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="workflow_runs")
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("idempotency_key")
