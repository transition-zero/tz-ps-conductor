"""keep the variable names a workflow run's request gave a value for

Revision ID: 0032
Revises: 0031

A run that the release before this one started names no variable, so a retry under its
idempotency key is refused rather than answered: the store cannot tell a value the request
gave from a value the run took from an earlier run.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("given_variable_names_json", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("workflow_runs", "given_variable_names_json")
