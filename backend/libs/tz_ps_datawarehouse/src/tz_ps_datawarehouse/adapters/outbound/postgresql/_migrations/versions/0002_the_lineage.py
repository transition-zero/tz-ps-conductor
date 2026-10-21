"""the lineage: components, values, their removals and the snapshots

Revision ID: 0002
Revises: 0001
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    _create_snapshot()
    _create_component()
    _create_value()
    for removal, removed in (("component_removal", "component"), ("value_removal", "value")):
        _create_removal(removal, removed)
    for listing, listed in (("snapshot_component", "component"), ("snapshot_value", "value")):
        _create_snapshot_rows(listing, listed)
    _add_the_snapshot_columns()
    _update_the_current_version_to_not_null()


def _create_snapshot() -> None:
    op.create_table(
        "snapshot",
        sa.Column("snapshot_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id"],
            ["network.network_id"],
            name=op.f("fk_snapshot_network_id"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("snapshot_id", name=op.f("pk_snapshot")),
        sa.UniqueConstraint(
            "snapshot_id", "network_id", name=op.f("uq_snapshot_snapshot_id_network_id")
        ),
        sa.UniqueConstraint(
            "network_id", "version_number", name=op.f("uq_snapshot_network_id_version_number")
        ),
        sa.ForeignKeyConstraint(
            ["network_id", "version_number"],
            ["version.network_id", "version.version_number"],
            name=op.f("fk_snapshot_network_id_version_number"),
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
    )


def _added_in(table: str) -> tuple[sa.Column[int], sa.ForeignKeyConstraint]:
    return (
        sa.Column("added_in", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id", "added_in"],
            ["version.network_id", "version.version_number"],
            name=op.f(f"fk_{table}_network_id_added_in"),
            ondelete="CASCADE",
        ),
    )


def _create_component() -> None:
    op.create_table(
        "component",
        sa.Column("row_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        *_added_in("component"),
        sa.PrimaryKeyConstraint("row_id", name=op.f("pk_component")),
        sa.UniqueConstraint("row_id", "network_id", name=op.f("uq_component_row_id_network_id")),
    )
    op.create_index(
        op.f("ix_component_network_id_added_in"), "component", ["network_id", "added_in"]
    )
    op.create_index(
        op.f("ix_component_network_id_component_type_name"),
        "component",
        ["network_id", "component_type", "name"],
    )


_VALUE_KIND_FILLS_ITS_COLUMNS = (
    "CASE value_kind"
    " WHEN 'scalar' THEN num_nonnulls(number_value, text_value, boolean_value) = 1"
    " AND (integer_value IS NULL OR number_value IS NOT NULL)"
    ' AND num_nonnulls(curve_x, "values") = 0'
    " WHEN 'constant' THEN number_value IS NOT NULL"
    ' AND num_nonnulls(integer_value, text_value, boolean_value, curve_x, "values") = 0'
    " WHEN 'curve' THEN num_nonnulls(curve_x, \"values\") = 2"
    " AND num_nonnulls(number_value, integer_value, text_value, boolean_value) = 0"
    " WHEN 'series' THEN \"values\" IS NOT NULL"
    " AND num_nonnulls(number_value, integer_value, text_value, boolean_value, curve_x) = 0"
    " ELSE false END"
)


def _create_value() -> None:
    op.create_table(
        "value",
        sa.Column("row_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("component_name", sa.Text(), nullable=False),
        sa.Column("attribute", sa.Text(), nullable=False),
        sa.Column("is_unmapped", sa.Boolean(), nullable=False),
        sa.Column("is_output", sa.Boolean(), nullable=False),
        sa.Column("value_kind", sa.Text(), nullable=False),
        sa.Column("number_value", sa.Double(), nullable=True),
        sa.Column("integer_value", sa.BigInteger(), nullable=True),
        sa.Column("text_value", sa.Text(), nullable=True),
        sa.Column("boolean_value", sa.Boolean(), nullable=True),
        sa.Column("curve_x", postgresql.ARRAY(sa.Double()), nullable=True),
        sa.Column("values", postgresql.ARRAY(sa.Double()), nullable=True),
        *_added_in("value"),
        sa.PrimaryKeyConstraint("row_id", name=op.f("pk_value")),
        sa.UniqueConstraint("row_id", "network_id", name=op.f("uq_value_row_id_network_id")),
        sa.CheckConstraint(_VALUE_KIND_FILLS_ITS_COLUMNS, name=op.f("ck_value_value_kind")),
    )
    op.create_index(op.f("ix_value_attribute_number_value"), "value", ["attribute", "number_value"])
    op.create_index(op.f("ix_value_attribute_text_value"), "value", ["attribute", "text_value"])
    op.create_index(op.f("ix_value_network_id_added_in"), "value", ["network_id", "added_in"])
    op.create_index(
        op.f("ix_value_network_id_component_type_component_name_attribute"),
        "value",
        ["network_id", "component_type", "component_name", "attribute"],
    )


def _build_same_network_row_key(table: str, listed: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["row_id", "network_id"],
        [f"{listed}.row_id", f"{listed}.network_id"],
        name=op.f(f"fk_{table}_row_id_network_id"),
        ondelete="CASCADE",
    )


def _create_removal(table: str, removed: str) -> None:
    op.create_table(
        table,
        sa.Column("row_id", sa.BigInteger(), nullable=False),
        sa.Column("removed_in", sa.Integer(), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id", "removed_in"],
            ["version.network_id", "version.version_number"],
            name=op.f(f"fk_{table}_network_id_removed_in"),
            ondelete="CASCADE",
        ),
        _build_same_network_row_key(table, removed),
        sa.PrimaryKeyConstraint("row_id", "removed_in", name=op.f(f"pk_{table}")),
    )
    op.create_index(op.f(f"ix_{table}_network_id_removed_in"), table, ["network_id", "removed_in"])


def _create_snapshot_rows(table: str, listed: str) -> None:
    op.create_table(
        table,
        sa.Column("snapshot_id", sa.BigInteger(), nullable=False),
        sa.Column("row_id", sa.BigInteger(), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        _build_same_network_row_key(table, listed),
        sa.ForeignKeyConstraint(
            ["snapshot_id", "network_id"],
            ["snapshot.snapshot_id", "snapshot.network_id"],
            name=op.f(f"fk_{table}_snapshot_id_network_id"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("snapshot_id", "row_id", name=op.f(f"pk_{table}")),
    )
    op.create_index(op.f(f"ix_{table}_row_id"), table, ["row_id"])


def _add_the_snapshot_columns() -> None:
    """``NOT NULL`` with no default, so a database already holding a version refuses it."""
    op.add_column("version", sa.Column("keyframe_snapshot_id", sa.BigInteger(), nullable=False))
    op.add_column("version", sa.Column("changes_since_keyframe", sa.Integer(), nullable=False))
    op.create_foreign_key(
        op.f("fk_version_keyframe_snapshot_id_network_id"),
        "version",
        "snapshot",
        ["keyframe_snapshot_id", "network_id"],
        ["snapshot_id", "network_id"],
        deferrable=True,
        initially="DEFERRED",
    )


def _update_the_current_version_to_not_null() -> None:
    op.alter_column("network", "current_version_number", existing_type=sa.Integer(), nullable=False)


def downgrade() -> None:
    op.alter_column("network", "current_version_number", existing_type=sa.Integer(), nullable=True)
    op.drop_constraint(
        op.f("fk_version_keyframe_snapshot_id_network_id"), "version", type_="foreignkey"
    )
    op.drop_column("version", "changes_since_keyframe")
    op.drop_column("version", "keyframe_snapshot_id")
    for table in (
        "value_removal",
        "snapshot_value",
        "snapshot_component",
        "component_removal",
        "value",
        "component",
        "snapshot",
    ):
        op.drop_table(table)
