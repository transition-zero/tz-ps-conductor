"""keep the run values key of a run's input and target handovers

Revision ID: 0018
Revises: 0017
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("input_run_values_key", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("target_run_values_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "target_run_values_key")
    op.drop_column("runs", "input_run_values_key")
