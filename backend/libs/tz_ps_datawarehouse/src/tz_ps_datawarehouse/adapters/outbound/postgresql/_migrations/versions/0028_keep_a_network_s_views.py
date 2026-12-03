"""keep a network's views

Revision ID: 0028
Revises: 0027
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "network_views",
        sa.Column(
            "network_id",
            sa.BigInteger,
            sa.ForeignKey(
                "network.network_id",
                ondelete="CASCADE",
                name="fk_network_views_network_id",
            ),
            primary_key=True,
        ),
        sa.Column("write_count", sa.Integer, nullable=False),
        sa.Column("document", JSONB, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("network_views")
