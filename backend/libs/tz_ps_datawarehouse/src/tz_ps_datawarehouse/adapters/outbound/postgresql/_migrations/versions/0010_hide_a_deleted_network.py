"""hide a deleted network: a delete empties network.project_id, and a scheduled job removes
the network's rows later

Revision ID: 0010
Revises: 0009

A downgrade removes every hidden network first, because the older schema cannot hold one. It
deletes in parts, but Alembic runs it in one transaction, which holds every lock until it ends.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

_PART_ROW_COUNT = 5_000

_A_HIDDEN_NETWORK = (
    "SELECT network_id FROM network WHERE project_id IS NULL ORDER BY network_id LIMIT 1"
)

_KEYFRAMES = "SELECT keyframe_id FROM keyframe WHERE network_id = :network_id"

# The tables of this revision, rows that point at a row first, so no part cascades past its limit.
_PART_DELETES = (
    *(
        f"DELETE FROM {table} WHERE (keyframe_id, row_id) IN (SELECT keyframe_id, row_id"
        f" FROM {table} WHERE keyframe_id IN ({_KEYFRAMES}) LIMIT :limit)"
        for table in ("keyframe_value", "keyframe_component")
    ),
    *(
        f"DELETE FROM {table} WHERE (row_id, removed_in) IN (SELECT row_id, removed_in"
        f" FROM {table} WHERE network_id = :network_id LIMIT :limit)"
        for table in ("value_removal", "component_removal")
    ),
    *(
        f"DELETE FROM {table} WHERE row_id IN (SELECT row_id"
        f" FROM {table} WHERE network_id = :network_id LIMIT :limit)"
        for table in ("value", "component")
    ),
    "DELETE FROM version WHERE (network_id, version_number) IN (SELECT network_id, version_number"
    " FROM version WHERE network_id = :network_id ORDER BY version_number DESC LIMIT :limit)",
)

_NETWORK_DELETE = "DELETE FROM network WHERE network_id = :network_id AND project_id IS NULL"


def upgrade() -> None:
    op.alter_column("network", "project_id", nullable=True)


def downgrade() -> None:
    connection = op.get_bind()
    while (network_id := connection.execute(sa.text(_A_HIDDEN_NETWORK)).scalar()) is not None:
        _delete_the_network(connection, network_id)
    op.alter_column("network", "project_id", nullable=False)


def _delete_the_network(connection: sa.Connection, network_id: int) -> None:
    parameters = {"network_id": network_id, "limit": _PART_ROW_COUNT}
    for statement in _PART_DELETES:
        while connection.execute(sa.text(statement), parameters).rowcount > 0:
            pass
    connection.execute(sa.text(_NETWORK_DELETE), parameters)
