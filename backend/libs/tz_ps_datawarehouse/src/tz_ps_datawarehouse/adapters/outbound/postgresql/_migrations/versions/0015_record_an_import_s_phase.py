"""record an import's phase

Revision ID: 0015
Revises: 0014

An import before this revision has no phase, and one still running reads as having none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("phase", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("imports", "phase")
