"""record each save of a step output

Revision ID: 0029
Revises: 0028
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workflow_run_saves",
        sa.Column("run_id", sa.String(), primary_key=True),
        sa.Column("step_key", sa.String(), primary_key=True),
        sa.Column("network_project", sa.String(), primary_key=True),
        sa.Column("network_name", sa.String(), primary_key=True),
        sa.Column("version_id", sa.String(), nullable=False),
        sa.Column("saved_at", sa.String(), nullable=False),
        sa.Column("project", sa.String(), nullable=True),
        sa.Column("workflow_name", sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("workflow_run_saves")
