"""count an attempt's log restarts

Revision ID: 0008
Revises: 0007
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "run_log_restarts",
        sa.Column("job_id", sa.Text(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("restart", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("job_id", "attempt", name=op.f("pk_run_log_restarts")),
    )


def downgrade() -> None:
    op.drop_table("run_log_restarts")
