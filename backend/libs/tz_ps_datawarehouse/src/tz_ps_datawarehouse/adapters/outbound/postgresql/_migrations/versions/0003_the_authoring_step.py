"""the authoring step: the workflow step that saved a version

Revision ID: 0003
Revises: 0002
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("version", sa.Column("authoring_workflow_run_id", sa.Text(), nullable=True))
    op.add_column("version", sa.Column("authoring_step_key", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("version", "authoring_step_key")
    op.drop_column("version", "authoring_workflow_run_id")
