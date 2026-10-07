"""the spine: projects, their aliases, networks and versions

Revision ID: 0001
Revises:
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    _create_project()
    _create_project_alias()
    _create_network()
    _create_version()


def _create_project() -> None:
    project = op.create_table(
        "project",
        sa.Column("project_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("project_id", name=op.f("pk_project")),
        sa.UniqueConstraint("name", name=op.f("uq_project_name")),
    )
    op.execute(project.insert().values(name="", created_at=sa.func.now(), updated_at=sa.func.now()))


def _create_project_alias() -> None:
    op.create_table(
        "project_alias",
        sa.Column("old_name", sa.Text(), nullable=False),
        sa.Column("renamed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("new_name", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("old_name", "renamed_at", name=op.f("pk_project_alias")),
    )


def _create_network() -> None:
    op.create_table(
        "network",
        sa.Column("network_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("current_version_number", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(
            ["project_id"], ["project.project_id"], name=op.f("fk_network_project_id")
        ),
        sa.PrimaryKeyConstraint("network_id", name=op.f("pk_network")),
        sa.UniqueConstraint("project_id", "name", name=op.f("uq_network_project_id_name")),
    )


def _create_version() -> None:
    op.create_table(
        "version",
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("parent_version_number", sa.Integer(), nullable=True),
        sa.Column("merge_parent_version_number", sa.Integer(), nullable=True),
        sa.Column("ancestors", postgresql.ARRAY(sa.Integer()), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_accessed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("authoring_run_id", sa.Text(), nullable=True),
        sa.Column("authoring_attempt_id", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("framework_name", sa.Text(), nullable=False),
        sa.Column("network_description", sa.Text(), nullable=False),
        sa.Column("metadata", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("timesteps", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id"],
            ["network.network_id"],
            name=op.f("fk_version_network_id"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["network_id", "parent_version_number"],
            ["version.network_id", "version.version_number"],
            name=op.f("fk_version_network_id_parent_version_number"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["network_id", "merge_parent_version_number"],
            ["version.network_id", "version.version_number"],
            name=op.f("fk_version_network_id_merge_parent_version_number"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("network_id", "version_number", name=op.f("pk_version")),
        sa.UniqueConstraint("authoring_attempt_id", name=op.f("uq_version_authoring_attempt_id")),
    )
    op.create_index(
        op.f("ix_version_ancestors"),
        "version",
        ["ancestors"],
        unique=False,
        postgresql_using="gin",
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_version_ancestors"), table_name="version", postgresql_using="gin")
    op.drop_table("version")
    op.drop_table("network")
    op.drop_table("project_alias")
    op.drop_table("project")
