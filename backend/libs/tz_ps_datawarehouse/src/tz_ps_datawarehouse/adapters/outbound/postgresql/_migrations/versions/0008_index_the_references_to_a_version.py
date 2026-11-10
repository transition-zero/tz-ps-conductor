"""index the references to a version: a version's parent and its keyframe

Revision ID: 0008
Revises: 0007

Without them, each version that a delete removes reads every version of its network.
"""

from __future__ import annotations

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        op.f("ix_version_network_id_parent_version_number"),
        "version",
        ["network_id", "parent_version_number"],
    )
    op.create_index(
        op.f("ix_version_keyframe_id_network_id"), "version", ["keyframe_id", "network_id"]
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_version_keyframe_id_network_id"), table_name="version")
    op.drop_index(op.f("ix_version_network_id_parent_version_number"), table_name="version")
