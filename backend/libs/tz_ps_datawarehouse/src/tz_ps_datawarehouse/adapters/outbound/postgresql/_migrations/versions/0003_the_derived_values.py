"""the derived values a version holds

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
    # The default fills the versions already held, then goes, as the schema declares none.
    op.add_column(
        "version",
        sa.Column(
            "derived_values",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
    op.alter_column("version", "derived_values", server_default=None)


def downgrade() -> None:
    op.drop_column("version", "derived_values")
