"""key the guard of one live run on the stored workflow, and keep the version a save ran

Revision ID: 0035
Revises: 0034

A run the release before this one started names no first version, so the index does not
hold its workflow while it is live; a start looks for such a run itself. A save takes the
version of its run where the store still holds the run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

_INDEX = "ux_workflow_runs_live_workflow"
_LIVE = "status IN ('queued', 'running')"


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("workflow_first_version_id", sa.Text(), nullable=True))
    op.execute(f"DROP INDEX {_INDEX}")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (workflow_first_version_id) "
        f"WHERE {_LIVE} AND workflow_first_version_id IS NOT NULL"
    )
    op.add_column("workflow_run_saves", sa.Column("workflow_version_id", sa.Text(), nullable=True))
    op.execute(
        "UPDATE workflow_run_saves SET workflow_version_id = workflow_runs.workflow_version_id "
        "FROM workflow_runs WHERE workflow_runs.run_id = workflow_run_saves.run_id"
    )


def downgrade() -> None:
    op.drop_column("workflow_run_saves", "workflow_version_id")
    op.execute(f"DROP INDEX {_INDEX}")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (project, workflow_name) "
        f"WHERE {_LIVE} AND workflow_version_id IS NOT NULL"
    )
    op.drop_column("workflow_runs", "workflow_first_version_id")
