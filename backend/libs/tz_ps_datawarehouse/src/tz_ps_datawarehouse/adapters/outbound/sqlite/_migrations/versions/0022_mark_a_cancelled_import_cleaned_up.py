"""mark a cancelled import cleaned up

Revision ID: 0022
Revises: 0021

A cancelled import before this revision has no mark, so the next start-up's sweep reads it
once more and marks it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.add_column(sa.Column("cleaned_up_at", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.drop_column("cleaned_up_at")
