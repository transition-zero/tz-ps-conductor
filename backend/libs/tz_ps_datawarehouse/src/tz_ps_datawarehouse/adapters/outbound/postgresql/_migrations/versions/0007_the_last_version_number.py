"""networks: the number of the last save, which no later save takes again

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
    op.add_column("network", sa.Column("last_version_number", sa.Integer(), nullable=True))
    op.execute(
        "UPDATE network SET last_version_number = ("
        "SELECT max(version_number) FROM version WHERE version.network_id = network.network_id)"
    )
    op.alter_column("network", "last_version_number", nullable=False)


def downgrade() -> None:
    op.drop_column("network", "last_version_number")
