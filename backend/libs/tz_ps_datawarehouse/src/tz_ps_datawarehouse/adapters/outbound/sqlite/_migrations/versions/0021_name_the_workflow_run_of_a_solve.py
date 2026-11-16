"""name the workflow run of a solve

Revision ID: 0021
Revises: 0020

A solve written before this revision is found again by its idempotency key, which the
engine builds as ``workflow:<run_id>:<step key>``. A client can send any key on
``POST /runs``, so only a run that reads a handover and writes one is read that way: that
route always builds a stored-version input and a new-version target, so no client can
make such a run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None

_INDEX = "ix_runs_workflow_run"

_PREFIX = "workflow:"

_BACKFILL = sa.text(
    "UPDATE runs SET workflow_run_id = substr("
    "    substr(idempotency_key, :start),"
    "    1,"
    "    instr(substr(idempotency_key, :start), ':') - 1"
    ") "
    "WHERE idempotency_key LIKE :pattern "
    "AND instr(substr(idempotency_key, :start), ':') > 1 "
    "AND input_kind = 'handover' AND target_kind = 'handover'"
)


def upgrade() -> None:
    with op.batch_alter_table("runs") as batch:
        batch.add_column(sa.Column("workflow_run_id", sa.String(), nullable=True))
    op.get_bind().execute(_BACKFILL, {"start": len(_PREFIX) + 1, "pattern": f"{_PREFIX}%"})
    op.create_index(_INDEX, "runs", ["workflow_run_id"])


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="runs")
    with op.batch_alter_table("runs") as batch:
        batch.drop_column("workflow_run_id")
