"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0031
Revises: 0030

A row that this revision reuses takes the status `reused` and keeps no output of its own,
so the release before it would read a step that succeeded and holds nothing. The downgrade
refuses while any row holds that status.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None

_A_REUSED_ROW = "SELECT 1 FROM workflow_steps WHERE status = 'reused' LIMIT 1"


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("from_run_id", sa.Text(), nullable=True))
    op.add_column("workflow_runs", sa.Column("from_step_key", sa.Text(), nullable=True))
    op.add_column("workflow_steps", sa.Column("reused_from_run_id", sa.Text(), nullable=True))
    op.create_index("ix_workflow_steps_reused_from", "workflow_steps", ["reused_from_run_id"])
    op.create_index("ix_workflow_runs_from_run", "workflow_runs", ["from_run_id"])


def downgrade() -> None:
    _validate_no_row_is_reused()
    op.drop_index("ix_workflow_runs_from_run", table_name="workflow_runs")
    op.drop_index("ix_workflow_steps_reused_from", table_name="workflow_steps")
    op.drop_column("workflow_steps", "reused_from_run_id")
    op.drop_column("workflow_runs", "from_step_key")
    op.drop_column("workflow_runs", "from_run_id")


def _validate_no_row_is_reused() -> None:
    if op.get_bind().execute(sa.text(_A_REUSED_ROW)).first() is not None:
        raise NotImplementedError(
            "0031 cannot be downgraded while a row is reused: the release before it has "
            "no such status, and the row keeps no output of its own"
        )
