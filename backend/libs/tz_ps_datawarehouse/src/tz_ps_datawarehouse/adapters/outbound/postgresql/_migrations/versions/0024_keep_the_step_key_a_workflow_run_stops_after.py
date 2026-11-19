"""keep the step key that a workflow run stops after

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
    op.add_column("workflow_runs", sa.Column("up_to_step_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_runs", "up_to_step_key")
