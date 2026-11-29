"""keep the description an import gives its network

Revision ID: 0020
Revises: 0019
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("network_description", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("imports", "network_description")
