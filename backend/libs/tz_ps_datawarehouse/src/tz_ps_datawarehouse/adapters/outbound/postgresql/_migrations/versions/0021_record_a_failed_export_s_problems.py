"""record a failed export's problems

Revision ID: 0021
Revises: 0020

An export before this revision recorded none, and reads as having none.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("exports", sa.Column("problems", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("exports", "problems")
