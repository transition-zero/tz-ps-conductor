"""handovers: the staging table, and one version per attempt within each network

Revision ID: 0003
Revises: 0002
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint(op.f("uq_version_authoring_attempt_id"), "version", type_="unique")
    op.create_unique_constraint(
        op.f("uq_version_network_id_authoring_attempt_id"),
        "version",
        ["network_id", "authoring_attempt_id"],
    )
    op.create_table(
        "staging_value",
        sa.Column("staging_key", sa.Text(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("component_name", sa.Text(), nullable=False),
        sa.Column("attribute", sa.Text(), nullable=False),
        sa.Column("values", postgresql.ARRAY(sa.Double()), nullable=False),
        sa.Column(
            "staged_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint(
            "staging_key",
            "component_type",
            "component_name",
            "attribute",
            name=op.f("pk_staging_value"),
        ),
    )


def downgrade() -> None:
    op.drop_table("staging_value")
    op.drop_constraint(
        op.f("uq_version_network_id_authoring_attempt_id"), "version", type_="unique"
    )
    op.create_unique_constraint(
        op.f("uq_version_authoring_attempt_id"), "version", ["authoring_attempt_id"]
    )
