"""the snapshot weightings a version holds

Revision ID: 0013
Revises: 0012
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0013"
down_revision = "0012"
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
