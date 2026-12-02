"""keep the item of a pass of a loop over a list

Revision ID: 0028
Revises: 0027
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workflow_steps", sa.Column("item", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_steps", "item")
