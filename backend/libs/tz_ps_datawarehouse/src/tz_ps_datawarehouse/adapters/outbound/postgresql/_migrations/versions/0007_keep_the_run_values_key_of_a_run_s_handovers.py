"""keep the run values key of a run's input and target handovers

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
    op.add_column("runs", sa.Column("input_run_values_key", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("target_run_values_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "target_run_values_key")
    op.drop_column("runs", "input_run_values_key")
