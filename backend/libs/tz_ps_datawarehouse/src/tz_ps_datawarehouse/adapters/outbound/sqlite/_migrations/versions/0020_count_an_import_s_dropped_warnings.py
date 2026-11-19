"""count an import's dropped warnings

Revision ID: 0020
Revises: 0019

An import before this revision dropped none, and reads as having dropped none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.add_column(
            sa.Column("dropped_warnings", sa.Integer(), nullable=False, server_default="0")
        )


def downgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.drop_column("dropped_warnings")
