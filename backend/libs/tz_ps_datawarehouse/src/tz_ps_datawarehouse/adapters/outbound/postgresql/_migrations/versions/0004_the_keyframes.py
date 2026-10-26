"""the snapshot tables become the keyframe tables

Revision ID: 0004
Revises: 0003
"""

from __future__ import annotations

from typing import NamedTuple

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


class _Names(NamedTuple):
    table: str
    version_column: str


_SNAPSHOT = _Names("snapshot", "keyframe_snapshot_id")
_KEYFRAME = _Names("keyframe", "keyframe_id")


def upgrade() -> None:
    _rename(_SNAPSHOT, _KEYFRAME)


def downgrade() -> None:
    _rename(_KEYFRAME, _SNAPSHOT)


def _rename(old: _Names, new: _Names) -> None:
    _rename_the_keyframe_table(old.table, new.table)
    for listed in ("component", "value"):
        _rename_a_listing(old.table, new.table, listed)
    op.alter_column("version", old.version_column, new_column_name=new.version_column)
    _rename_constraint(
        "version",
        f"fk_version_{old.version_column}_network_id",
        f"fk_version_{new.version_column}_network_id",
    )


def _rename_the_keyframe_table(old: str, new: str) -> None:
    op.rename_table(old, new)
    op.alter_column(new, f"{old}_id", new_column_name=f"{new}_id")
    op.execute(f"ALTER SEQUENCE {old}_{old}_id_seq RENAME TO {new}_{new}_id_seq")
    for suffix in ("network_id", "network_id_version_number"):
        _rename_constraint(new, f"fk_{old}_{suffix}", f"fk_{new}_{suffix}")
    _rename_constraint(new, f"pk_{old}", f"pk_{new}")
    _rename_constraint(new, f"uq_{old}_{old}_id_network_id", f"uq_{new}_{new}_id_network_id")
    _rename_constraint(
        new, f"uq_{old}_network_id_version_number", f"uq_{new}_network_id_version_number"
    )


def _rename_a_listing(old: str, new: str, listed: str) -> None:
    old_listing, new_listing = f"{old}_{listed}", f"{new}_{listed}"
    op.rename_table(old_listing, new_listing)
    op.alter_column(new_listing, f"{old}_id", new_column_name=f"{new}_id")
    _rename_constraint(new_listing, f"pk_{old_listing}", f"pk_{new_listing}")
    _rename_constraint(
        new_listing,
        f"fk_{old_listing}_row_id_network_id",
        f"fk_{new_listing}_row_id_network_id",
    )
    _rename_constraint(
        new_listing,
        f"fk_{old_listing}_{old}_id_network_id",
        f"fk_{new_listing}_{new}_id_network_id",
    )
    op.execute(f"ALTER INDEX ix_{old_listing}_row_id RENAME TO ix_{new_listing}_row_id")


def _rename_constraint(table: str, old: str, new: str) -> None:
    op.execute(f"ALTER TABLE {table} RENAME CONSTRAINT {old} TO {new}")
