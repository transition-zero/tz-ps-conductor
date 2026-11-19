"""keep the run values key of a run's input and target handovers

Revision ID: 0019
Revises: 0018
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("input_run_values_key", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("target_run_values_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "target_run_values_key")
    op.drop_column("runs", "input_run_values_key")
