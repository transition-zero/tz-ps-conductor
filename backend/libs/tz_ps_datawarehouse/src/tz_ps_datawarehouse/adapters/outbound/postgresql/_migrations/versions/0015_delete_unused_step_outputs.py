"""delete the step outputs of a run that nobody used

Revision ID: 0015
Revises: 0014
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "workflow_runs", sa.Column("outputs_used_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "workflow_runs", sa.Column("outputs_deleted_at", sa.DateTime(timezone=True), nullable=True)
    )
    # The end of a run is the first use of its outputs, and a run that ended before this
    # revision has no use, so the sweep would never list it and its outputs would stay.
    op.execute(
        sa.text(
            "UPDATE workflow_runs SET outputs_used_at = finished_at "
            "WHERE outputs_used_at IS NULL AND finished_at IS NOT NULL"
        )
    )


def downgrade() -> None:
    op.drop_column("workflow_runs", "outputs_deleted_at")
    op.drop_column("workflow_runs", "outputs_used_at")
