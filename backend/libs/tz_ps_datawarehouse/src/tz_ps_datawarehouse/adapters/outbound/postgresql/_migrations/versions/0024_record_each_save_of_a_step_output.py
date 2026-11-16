"""record each save of a step output

Revision ID: 0024
Revises: 0023
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workflow_run_saves",
        sa.Column("run_id", sa.Text(), primary_key=True),
        sa.Column("step_key", sa.Text(), primary_key=True),
        sa.Column("network_project", sa.Text(), primary_key=True),
        sa.Column("network_name", sa.Text(), primary_key=True),
        sa.Column("version_id", sa.Text(), nullable=False),
        sa.Column("saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("project", sa.Text(), nullable=True),
        sa.Column("workflow_name", sa.Text(), nullable=True),
    )
    op.create_index(
        "ix_workflow_run_saves_workflow",
        "workflow_run_saves",
        ["project", "workflow_name", "saved_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_workflow_run_saves_workflow", table_name="workflow_run_saves")
    op.drop_table("workflow_run_saves")
