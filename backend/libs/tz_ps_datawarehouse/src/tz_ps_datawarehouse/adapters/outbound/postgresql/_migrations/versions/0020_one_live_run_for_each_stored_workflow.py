"""name the workflow version a run runs, and hold one live run for each stored workflow

Revision ID: 0020
Revises: 0019
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import (
    LIVE_RUN_OF_A_STORED_WORKFLOW,
)

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

_INDEX = "ux_workflow_runs_live_workflow"


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("workflow_version_id", sa.Text(), nullable=True))
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (project, workflow_name) "
        f"WHERE {LIVE_RUN_OF_A_STORED_WORKFLOW}"
    )


def downgrade() -> None:
    op.execute(f"DROP INDEX {_INDEX}")
    op.drop_column("workflow_runs", "workflow_version_id")
