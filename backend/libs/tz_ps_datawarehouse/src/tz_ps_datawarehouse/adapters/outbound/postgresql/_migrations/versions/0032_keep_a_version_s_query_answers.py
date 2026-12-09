"""keep a version's query answers

Revision ID: 0029
Revises: 0028
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "version_query_answer",
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("digest", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id", "version_number"],
            ["version.network_id", "version.version_number"],
            name=op.f("fk_version_query_answer_network_id_version_number"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "network_id", "version_number", "digest", name=op.f("pk_version_query_answer")
        ),
    )


def downgrade() -> None:
    op.drop_table("version_query_answer")
