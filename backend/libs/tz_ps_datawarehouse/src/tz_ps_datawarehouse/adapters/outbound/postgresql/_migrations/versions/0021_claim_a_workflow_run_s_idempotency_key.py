"""claim a workflow run's idempotency key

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

_INDEX = "ux_workflow_runs_idempotency_key"


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("idempotency_key", sa.Text(), nullable=True))
    op.create_index(_INDEX, "workflow_runs", ["idempotency_key"], unique=True)


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="workflow_runs")
    op.drop_column("workflow_runs", "idempotency_key")
