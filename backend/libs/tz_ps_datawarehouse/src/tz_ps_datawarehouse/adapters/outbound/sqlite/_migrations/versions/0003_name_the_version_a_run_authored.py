"""name the version a run authored

Revision ID: 0003
Revises: 0002

A run finished before this revision authored no network version, so its
``output_version_id`` stays null and the results it produced are only reachable
by run id.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("output_version_id", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.drop_column("output_version_id")
