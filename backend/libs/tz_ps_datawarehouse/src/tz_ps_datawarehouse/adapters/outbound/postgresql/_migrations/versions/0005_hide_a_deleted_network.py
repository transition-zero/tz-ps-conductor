"""hide a deleted network: a delete empties network.project_id, and a scheduled job removes
the network's rows later

Revision ID: 0005
Revises: 0004

A downgrade removes every hidden network first, because the older schema cannot hold one.
"""

from __future__ import annotations

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("network", "project_id", nullable=True)


def downgrade() -> None:
    op.execute("DELETE FROM network WHERE project_id IS NULL")
    op.alter_column("network", "project_id", nullable=False)
