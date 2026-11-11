"""the snapshot weightings a version holds

Revision ID: 0010
Revises: 0009
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # NULL weighs every snapshot 1, so a version saved before this revision needs no fill.
    op.add_column(
        "version",
        sa.Column("snapshot_weightings", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("version", "snapshot_weightings")
