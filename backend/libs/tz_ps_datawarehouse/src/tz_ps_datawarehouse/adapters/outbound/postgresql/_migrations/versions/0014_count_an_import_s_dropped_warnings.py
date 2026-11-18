"""count an import's dropped warnings

Revision ID: 0014
Revises: 0013

An import before this revision dropped none, and reads as having dropped none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "imports",
        sa.Column("dropped_warnings", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("imports", "dropped_warnings")
