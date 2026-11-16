"""keep the item of a pass of a loop over a list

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
    op.add_column("workflow_steps", sa.Column("item", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_steps", "item")
