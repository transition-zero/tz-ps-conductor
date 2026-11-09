"""name the project and the workflow of a workflow run

Revision ID: 0006
Revises: 0005
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("project", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("workflow_name", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_runs", "workflow_name")
    op.drop_column("workflow_runs", "project")
