"""search: the index a condition on a text value reads

Revision ID: 0005
Revises: 0004
"""

from __future__ import annotations

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(op.f("ix_value_attribute_text_value"), "value", ["attribute", "text_value"])


def downgrade() -> None:
    op.drop_index(op.f("ix_value_attribute_text_value"), table_name="value")
