"""archive: the batch whose object in the object store holds a copy of a row's numbers

Revision ID: 0006
Revises: 0005
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("value", sa.Column("archived_in", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("value", "archived_in")
