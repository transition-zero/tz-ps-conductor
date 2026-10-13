"""the solver log: the lines each attempt at a run wrote

Revision ID: 0007
Revises: 0006
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "run_log_lines",
        sa.Column("seq", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("run_id", sa.Text(), nullable=False),
        sa.Column("job_id", sa.Text(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("dropped", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("seq", name=op.f("pk_run_log_lines")),
    )
    op.create_index(op.f("ix_run_log_lines_run_id_seq"), "run_log_lines", ["run_id", "seq"])
    op.create_index(
        op.f("ix_run_log_lines_job_id_attempt_seq"),
        "run_log_lines",
        ["job_id", "attempt", "seq"],
    )


def downgrade() -> None:
    op.drop_table("run_log_lines")
