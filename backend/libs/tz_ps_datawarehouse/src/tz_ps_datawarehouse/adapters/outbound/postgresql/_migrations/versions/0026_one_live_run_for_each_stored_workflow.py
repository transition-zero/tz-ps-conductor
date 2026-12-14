"""name the workflow version a run runs, and hold one live run for each stored workflow

Revision ID: 0026
Revises: 0025
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

_INDEX = "ux_workflow_runs_live_workflow"
_LIVE_RUN_OF_A_STORED_WORKFLOW = (
    "status IN ('queued', 'running') AND workflow_version_id IS NOT NULL"
)


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("workflow_version_id", sa.Text(), nullable=True))
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (project, workflow_name) "
        f"WHERE {_LIVE_RUN_OF_A_STORED_WORKFLOW}"
    )


def downgrade() -> None:
    op.execute(f"DROP INDEX {_INDEX}")
    op.drop_column("workflow_runs", "workflow_version_id")
