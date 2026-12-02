"""mark a cancelled import cleaned up

Revision ID: 0016
Revises: 0015

A cancelled import before this revision has no mark, so the next start-up's sweep reads it
once more and marks it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("cleaned_up_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("imports", "cleaned_up_at")
