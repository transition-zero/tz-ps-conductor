"""key the guard of one live run on the stored workflow, and keep the version a save ran

Revision ID: 0037
Revises: 0036

A run the release before this one started names no first version, so the index does not
hold its workflow while it is live; a start looks for such a run itself. A save takes the
version of its run where the store still holds the run.

The release before this one holds one live run for each project and name, which a rename
and a new workflow under the old name can have broken, so the downgrade refuses, naming the
runs, until all but one of each such set has ended.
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
_LIVE_RUNS_SHARING_A_NAME = (
    f"SELECT run_id FROM workflow_runs WHERE {_LIVE} AND workflow_version_id IS NOT NULL "
    "AND (project, workflow_name) IN (SELECT project, workflow_name FROM workflow_runs "
    f"WHERE {_LIVE} AND workflow_version_id IS NOT NULL GROUP BY project, workflow_name "
    "HAVING count(*) > 1) ORDER BY run_id"
)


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
    _validate_no_two_live_runs_share_a_name()
    with op.batch_alter_table("workflow_run_saves") as batch:
        batch.drop_column("workflow_version_id")
    op.execute(f"DROP INDEX {_INDEX}")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON workflow_runs (project, workflow_name) "
        f"WHERE {_LIVE} AND workflow_version_id IS NOT NULL"
    )
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("workflow_first_version_id")


def _validate_no_two_live_runs_share_a_name() -> None:
    sharing = op.get_bind().execute(sa.text(_LIVE_RUNS_SHARING_A_NAME)).scalars().all()
    if sharing:
        raise NotImplementedError(
            "0037 cannot be downgraded while two live runs share a project and a workflow name, "
            "which the release before it refuses: let all but one of these runs end, or cancel "
            f"them, first: {', '.join(repr(run_id) for run_id in sharing)}"
        )
