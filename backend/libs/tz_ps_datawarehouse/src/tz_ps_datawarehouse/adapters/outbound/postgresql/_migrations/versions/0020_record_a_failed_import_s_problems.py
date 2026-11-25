"""record a failed import's problems

Revision ID: 0020
Revises: 0019

An import before this revision recorded none, and reads as having none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("problems", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("imports", "problems")
