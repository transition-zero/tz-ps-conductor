"""keep a run's warnings

Revision ID: 0008
Revises: 0007

A run before this revision kept no warnings, and reads as having none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("warnings", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "warnings")
