"""claim an attempt's publish

Revision ID: 0010
Revises: 0009

An outcome stored before this revision held ``is_success``; it now holds ``status``.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("jobs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("version_write_started_at", sa.String(), nullable=True))

    op.execute(
        "UPDATE jobs SET outcome_json = json_set(json_remove(outcome_json, '$.is_success'), "
        "'$.status', CASE json_extract(outcome_json, '$.is_success') "
        "WHEN 1 THEN 'succeeded' ELSE 'failed' END) "
        "WHERE json_valid(outcome_json) AND json_extract(outcome_json, '$.is_success') IS NOT NULL"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE jobs SET outcome_json = json_set(json_remove(outcome_json, '$.status'), "
        "'$.is_success', json(CASE json_extract(outcome_json, '$.status') "
        "WHEN 'succeeded' THEN 'true' ELSE 'false' END)) "
        "WHERE json_valid(outcome_json) AND json_extract(outcome_json, '$.status') IS NOT NULL"
    )
    # Revision 0009 has no cancelled status, so a reader of it fails on the value.
    op.execute("UPDATE jobs SET status = 'failed' WHERE status = 'cancelled'")

    with op.batch_alter_table("jobs", schema=None) as batch_op:
        batch_op.drop_column("version_write_started_at")
