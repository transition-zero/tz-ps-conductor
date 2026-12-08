"""keep the step key that a workflow run stops after

Revision ID: 0034
Revises: 0033

A run and a step that this revision stops take the status `stopped`, which the release
before it cannot read, so the downgrade refuses while any row holds it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

_A_STOPPED_RUN_OR_STEP = (
    "SELECT 1 FROM workflow_runs WHERE status = 'stopped' "
    "UNION ALL "
    "SELECT 1 FROM workflow_steps WHERE status = 'stopped' "
    "LIMIT 1"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("up_to_step_key", sa.String(), nullable=True))


def downgrade() -> None:
    _validate_no_run_or_step_is_stopped()
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("up_to_step_key")


def _validate_no_run_or_step_is_stopped() -> None:
    if op.get_bind().execute(sa.text(_A_STOPPED_RUN_OR_STEP)).first() is not None:
        raise NotImplementedError(
            "0034 cannot be downgraded while a run or a step is stopped: the release "
            "before it has no such status and reads one as an unknown value"
        )
