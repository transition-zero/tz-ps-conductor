"""store workflows and their versions

Revision ID: 0015
Revises: 0014
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workflow",
        sa.Column("workflow_id", sa.BigInteger, sa.Identity(always=True), primary_key=True),
        sa.Column("project_id", sa.BigInteger, sa.ForeignKey("project.project_id"), nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("current_version_number", sa.Integer, nullable=False),
        sa.Column("current_version_id", sa.Text, nullable=False),
        sa.UniqueConstraint("project_id", "name", name="uq_workflow_project_id_name"),
    )
    op.execute('CREATE INDEX ix_workflow_project_name_c ON workflow (project_id, name COLLATE "C")')
    op.create_table(
        "workflow_version",
        sa.Column(
            "workflow_id",
            sa.BigInteger,
            sa.ForeignKey("workflow.workflow_id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("version_number", sa.Integer, primary_key=True),
        sa.Column("version_id", sa.Text, nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("description", sa.Text, nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("code_hash", sa.Text, nullable=False),
        sa.Column("parent_version_id", sa.Text, nullable=True),
        sa.Column("author", sa.Text, nullable=True),
        sa.Column("restored_from", sa.Text, nullable=True),
        sa.Column("copied_from_project", sa.Text, nullable=True),
        sa.Column("copied_from_workflow", sa.Text, nullable=True),
        sa.Column("copied_from_version_id", sa.Text, nullable=True),
        sa.UniqueConstraint(
            "workflow_id", "version_id", name="uq_workflow_version_workflow_id_version_id"
        ),
    )


def downgrade() -> None:
    op.drop_table("workflow_version")
    op.drop_index("ix_workflow_project_name_c", table_name="workflow")
    op.drop_table("workflow")
