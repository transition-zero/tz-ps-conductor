"""keep the variable names a workflow run's request gave a value for

Revision ID: 0036
Revises: 0035

A run that the release before this one started names no variable, so a retry under its
idempotency key is refused rather than answered: the store cannot tell a value the request
gave from a value the run took from an earlier run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.add_column(sa.Column("given_variable_names_json", sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch:
        batch.drop_column("given_variable_names_json")
