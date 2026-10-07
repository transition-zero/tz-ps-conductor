"""search: the bus set of each version, and the indexes a search across versions reads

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

_VALUE_INDEXES = ("text_value", "total", "minimum", "maximum")


def upgrade() -> None:
    op.add_column("version", sa.Column("bus_set_hash", sa.LargeBinary(), nullable=False))
    op.create_index(op.f("ix_version_bus_set_hash"), "version", ["bus_set_hash"])
    for column in _VALUE_INDEXES:
        op.create_index(op.f(f"ix_value_attribute_{column}"), "value", ["attribute", column])


def downgrade() -> None:
    for column in reversed(_VALUE_INDEXES):
        op.drop_index(op.f(f"ix_value_attribute_{column}"), table_name="value")
    op.drop_index(op.f("ix_version_bus_set_hash"), table_name="version")
    op.drop_column("version", "bus_set_hash")
