"""give a run an input and a target

Revision ID: 0011
Revises: 0010

A run before this revision solved a stored version into a new version, so it gets those
two kinds. A run that named no network had no readable result: it is deleted, with its
jobs, its log lines and its log restarts. A downgrade cannot bring those back.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

_RUNS_WITH_NO_NETWORK = "SELECT run_id FROM runs WHERE network_project IS NULL"

_JOBS_OF_RUNS_WITH_NO_NETWORK = f"SELECT job_id FROM jobs WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})"

_INPUT_AND_TARGET_COLUMNS = (
    "input_kind",
    "input_framework",
    "input_topology_key",
    "input_series_key",
    "target_kind",
    "target_topology_key",
    "target_series_key",
)


def upgrade() -> None:
    _delete_the_runs_with_no_network()
    for name in _INPUT_AND_TARGET_COLUMNS:
        op.add_column("runs", sa.Column(name, sa.Text(), nullable=True))
    op.execute("UPDATE runs SET input_kind = 'stored-version', target_kind = 'new-version'")
    op.alter_column("runs", "input_kind", existing_type=sa.Text(), nullable=False)
    op.alter_column("runs", "target_kind", existing_type=sa.Text(), nullable=False)


def _delete_the_runs_with_no_network() -> None:
    op.execute(f"DELETE FROM run_log_restarts WHERE job_id IN ({_JOBS_OF_RUNS_WITH_NO_NETWORK})")
    op.execute(f"DELETE FROM run_log_lines WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})")
    op.execute(f"DELETE FROM jobs WHERE run_id IN ({_RUNS_WITH_NO_NETWORK})")
    op.execute("DELETE FROM runs WHERE network_project IS NULL")


def downgrade() -> None:
    for name in reversed(_INPUT_AND_TARGET_COLUMNS):
        op.drop_column("runs", name)
