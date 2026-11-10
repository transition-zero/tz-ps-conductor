"""date a network by its current version

Revision ID: 0007
Revises: 0006
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

_PROJECT_SORT_NAME = "(CASE WHEN name = '' THEN '_unassigned' ELSE name END) COLLATE \"C\""


def upgrade() -> None:
    op.add_column(
        "network", sa.Column("current_created_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.execute(
        "UPDATE network SET current_created_at = version.created_at FROM version "
        "WHERE version.network_id = network.network_id "
        "AND version.version_number = network.current_version_number"
    )
    op.alter_column("network", "current_created_at", nullable=False)
    op.execute(
        "CREATE INDEX ix_network_current_created_at "
        "ON network (current_created_at DESC, network_id)"
    )
    op.create_index(
        "ix_network_project_current_created_at", "network", ["project_id", "current_created_at"]
    )
    op.execute('CREATE INDEX ix_network_project_name_c ON network (project_id, name COLLATE "C")')
    op.execute(f"CREATE INDEX ix_project_sort_name_c ON project ({_PROJECT_SORT_NAME})")


def downgrade() -> None:
    op.drop_index("ix_project_sort_name_c", table_name="project")
    op.drop_index("ix_network_project_name_c", table_name="network")
    op.drop_index("ix_network_project_current_created_at", table_name="network")
    op.drop_index("ix_network_current_created_at", table_name="network")
    op.drop_column("network", "current_created_at")
