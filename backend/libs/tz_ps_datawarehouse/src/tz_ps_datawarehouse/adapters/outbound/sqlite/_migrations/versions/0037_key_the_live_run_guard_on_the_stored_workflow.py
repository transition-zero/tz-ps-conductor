"""key the guard of one live run on the stored workflow, and keep the version a save ran

Revision ID: 0037
Revises: 0036

A run the release before this one started names no first version, so the index does not
hold its workflow while it is live; a start looks for such a run itself. A save takes the
version of its run where the store still holds the run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None

_INDEX = "ux_workflow_runs_live_workflow"
_LIVE = "status IN ('queued', 'running')"


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("workflow_first_version_id", sa.String(), nullable=True))
    op.execute(f"DROP INDEX {_INDEX}")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (workflow_first_version_id) "
        f"WHERE {_LIVE} AND workflow_first_version_id IS NOT NULL"
    )
    with op.batch_alter_table("workflow_run_saves") as batch:
        batch.add_column(sa.Column("workflow_version_id", sa.String(), nullable=True))
    op.execute(
        "UPDATE workflow_run_saves SET workflow_version_id = (SELECT workflow_version_id "
        "FROM workflow_runs WHERE workflow_runs.run_id = workflow_run_saves.run_id)"
    )


def downgrade() -> None:
    with op.batch_alter_table("workflow_run_saves") as batch:
        batch.drop_column("workflow_version_id")
    op.execute(f"DROP INDEX {_INDEX}")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (project, workflow_name) "
        f"WHERE {_LIVE} AND workflow_version_id IS NOT NULL"
    )
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("workflow_first_version_id")
