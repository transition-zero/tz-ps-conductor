"""name the method a run runs

Revision ID: 0007
Revises: 0006

A run before this revision ran its framework's default method: `plan` on Calliope and
`optimize` on PyPSA. Only a handover input names its framework in the run store, so a
stored-version input of a Calliope network reads as `optimize`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("method", sa.Text(), nullable=False, server_default="optimize"))
    op.execute("UPDATE runs SET method = 'plan' WHERE lower(input_framework) = 'calliope'")


def downgrade() -> None:
    op.drop_column("runs", "method")
