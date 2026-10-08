"""networks: the number of the last save, which no later save takes again

Revision ID: 0004
Revises: 0003
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("network", sa.Column("last_version_number", sa.Integer(), nullable=False))


def downgrade() -> None:
    op.drop_column("network", "last_version_number")
