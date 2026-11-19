"""keep the run values key of a run's input and target handovers

Revision ID: 0027
Revises: 0026
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.add_column(sa.Column("input_run_values_key", sa.String(), nullable=True))
        batch.add_column(sa.Column("target_run_values_key", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.drop_column("target_run_values_key")
        batch.drop_column("input_run_values_key")
