"""record how an import ended

Revision ID: 0007
Revises: 0006
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

_COLUMNS = (
    ("workflow_id", sa.String()),
    ("started_at", sa.String()),
    ("finished_at", sa.String()),
    ("version_id", sa.String()),
    ("failure_reason", sa.String()),
    ("failure_detail", sa.Text()),
    ("load_failure_reason", sa.String()),
)


def upgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        for name, column_type in _COLUMNS:
            batch.add_column(sa.Column(name, column_type, nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        for name, _ in reversed(_COLUMNS):
            batch.drop_column(name)
