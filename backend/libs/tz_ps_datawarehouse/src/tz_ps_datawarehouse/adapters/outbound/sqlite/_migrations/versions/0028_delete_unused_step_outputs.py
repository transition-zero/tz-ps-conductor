"""delete the step outputs of a run that nobody used

Revision ID: 0028
Revises: 0027
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("outputs_used_at", sa.String(), nullable=True))
        batch.add_column(sa.Column("outputs_deleted_at", sa.String(), nullable=True))
    # The end of a run is the first use of its outputs, and a run that ended before this
    # revision has no use, so the sweep would never list it and its outputs would stay.
    op.execute(
        sa.text(
            "UPDATE workflow_runs SET outputs_used_at = finished_at "
            "WHERE outputs_used_at IS NULL AND finished_at IS NOT NULL"
        )
    )


def downgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("outputs_deleted_at")
        batch.drop_column("outputs_used_at")
