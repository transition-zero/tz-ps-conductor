"""name the method a run runs

Revision ID: 0017
Revises: 0016

A run before this revision ran its framework's default method: `plan` on Calliope and
`optimize` on PyPSA. Only a handover input names its framework in the run store, so a
stored-version input of a Calliope network reads as `optimize`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.add_column(
            sa.Column("method", sa.String(), nullable=False, server_default="optimize")
        )
    op.execute("UPDATE runs SET method = 'plan' WHERE lower(input_framework) = 'calliope'")


def downgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.drop_column("method")
