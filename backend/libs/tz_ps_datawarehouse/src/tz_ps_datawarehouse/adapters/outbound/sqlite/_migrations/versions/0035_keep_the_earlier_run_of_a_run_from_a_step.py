"""keep the earlier run of a run from a step, and the run that a reused row reads

Revision ID: 0035
Revises: 0034

A row that this revision reuses takes the status `reused` and keeps no output of its own,
so the release before it would read a step that succeeded and holds nothing. The downgrade
refuses while any row holds that status.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

_A_REUSED_ROW = "SELECT 1 FROM workflow_steps WHERE status = 'reused' LIMIT 1"


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("from_run_id", sa.String(), nullable=True))
        batch.add_column(sa.Column("from_step_key", sa.String(), nullable=True))
        batch.create_index("ix_workflow_runs_from_run", ["from_run_id"])
    with op.batch_alter_table("workflow_steps") as batch:
        batch.add_column(sa.Column("reused_from_run_id", sa.String(), nullable=True))
        batch.create_index("ix_workflow_steps_reused_from", ["reused_from_run_id"])


def downgrade() -> None:
    _validate_no_row_is_reused()
    with op.batch_alter_table("workflow_steps") as batch:
        batch.drop_index("ix_workflow_steps_reused_from")
        batch.drop_column("reused_from_run_id")
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_index("ix_workflow_runs_from_run")
        batch.drop_column("from_step_key")
        batch.drop_column("from_run_id")


def _validate_no_row_is_reused() -> None:
    if op.get_bind().execute(sa.text(_A_REUSED_ROW)).first() is not None:
        raise NotImplementedError(
            "0035 cannot be downgraded while a row is reused: the release before it has "
            "no such status, and the row keeps no output of its own"
        )
