"""name the workflow run of a solve

Revision ID: 0029
Revises: 0028

A solve written before this revision is found again by its idempotency key, which the
engine builds as ``workflow:<run_id>:<step key>``. A client can send any key on
``POST /runs``, so only a run that reads a handover and writes one is read that way: that
route always builds a stored-version input and a new-version target, so no client can
make such a run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None

_INDEX = "ix_runs_workflow_run_id"

_PREFIX = "workflow:"

# strpos, not split_part alone: the key must hold a colon after the run id, as the SQLite
# revision requires, or "workflow:<run id>" with no step key would link on one database
# and not the other.
_BACKFILL = sa.text(
    "UPDATE runs SET workflow_run_id = split_part(idempotency_key, ':', 2) "
    "WHERE idempotency_key LIKE :pattern "
    "AND strpos(substr(idempotency_key, :start), ':') > 1 "
    "AND input_kind = 'handover' AND target_kind = 'handover'"
)


def upgrade() -> None:
    op.add_column("runs", sa.Column("workflow_run_id", sa.Text(), nullable=True))
    op.get_bind().execute(_BACKFILL, {"start": len(_PREFIX) + 1, "pattern": f"{_PREFIX}%"})
    op.create_index(_INDEX, "runs", ["workflow_run_id"])


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="runs")
    op.drop_column("runs", "workflow_run_id")
