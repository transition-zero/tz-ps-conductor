"""record an import's series file

Revision ID: 0003
Revises: 0002
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("staged_series_file", sa.Text(), nullable=True))
    op.add_column("imports", sa.Column("series_file_name", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("imports", "series_file_name")
    op.drop_column("imports", "staged_series_file")
