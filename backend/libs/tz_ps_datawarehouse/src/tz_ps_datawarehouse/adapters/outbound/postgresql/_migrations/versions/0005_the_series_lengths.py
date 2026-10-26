"""the length of each series, beside its values

Revision ID: 0005
Revises: 0004
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

_SERIES_HOLDS_ITS_LENGTH = (
    "length IS NOT DISTINCT FROM CASE value_kind WHEN 'series' THEN cardinality(\"values\") END"
)


def upgrade() -> None:
    op.add_column("value", sa.Column("length", sa.Integer(), nullable=True))
    op.execute("UPDATE value SET length = cardinality(\"values\") WHERE value_kind = 'series'")
    op.create_check_constraint(op.f("ck_value_length"), "value", _SERIES_HOLDS_ITS_LENGTH)


def downgrade() -> None:
    op.drop_column("value", "length")
