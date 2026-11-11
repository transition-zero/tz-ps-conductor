"""hide a deleted network: a delete empties network.project_id, and a scheduled job removes
the network's rows later

Revision ID: 0010
Revises: 0009

A downgrade removes every hidden network first, because the older schema cannot hold one.
"""

from __future__ import annotations

from alembic import op
from tz_ps_datawarehouse.adapters.outbound.postgresql._deleted_networks import (
    discard_part_of_a_deleted_network,
)

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("network", "project_id", nullable=True)


def downgrade() -> None:
    connection = op.get_bind()
    while discard_part_of_a_deleted_network(connection):
        pass
    op.alter_column("network", "project_id", nullable=False)
