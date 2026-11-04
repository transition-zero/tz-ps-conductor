"""record an import's series file

Revision ID: 0012
Revises: 0011
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.add_column(sa.Column("staged_series_file", sa.String(), nullable=True))
        batch.add_column(sa.Column("series_file_name", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.drop_column("series_file_name")
        batch.drop_column("staged_series_file")
