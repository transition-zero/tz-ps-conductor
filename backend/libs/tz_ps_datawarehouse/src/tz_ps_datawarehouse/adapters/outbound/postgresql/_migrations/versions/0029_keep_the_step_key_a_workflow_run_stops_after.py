"""keep the step key that a workflow run stops after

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
    op.add_column("workflow_runs", sa.Column("up_to_step_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_runs", "up_to_step_key")
