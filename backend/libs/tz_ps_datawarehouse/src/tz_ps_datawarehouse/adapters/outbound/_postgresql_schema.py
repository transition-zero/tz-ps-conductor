"""The PostgreSQL warehouse's tables, as the adapters query them. Only the revisions in
``_postgresql_migrations`` create or change them."""

from __future__ import annotations

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    MetaData,
    Table,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB

METADATA = MetaData(
    naming_convention={
        "ix": "ix_%(table_name)s_%(column_0_N_name)s",
        "uq": "uq_%(table_name)s_%(column_0_N_name)s",
        "fk": "fk_%(table_name)s_%(column_0_N_name)s",
        "pk": "pk_%(table_name)s",
    }
)

PROJECT = Table(
    "project",
    METADATA,
    Column("project_id", BigInteger, Identity(always=True), primary_key=True),
    # The empty name is the reserved unassigned project, which the first revision writes.
    Column("name", Text, nullable=False, unique=True),
    Column("description", Text, nullable=False, server_default=""),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)

PROJECT_ALIAS = Table(
    "project_alias",
    METADATA,
    Column("old_name", Text, primary_key=True),
    Column("renamed_at", DateTime(timezone=True), primary_key=True),
    Column("new_name", Text, nullable=False),
)

NETWORK = Table(
    "network",
    METADATA,
    Column("network_id", BigInteger, Identity(always=True), primary_key=True),
    Column("project_id", BigInteger, ForeignKey("project.project_id"), nullable=False),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("current_version_number", Integer, nullable=True),
    UniqueConstraint("project_id", "name"),
)

VERSION = Table(
    "version",
    METADATA,
    Column(
        "network_id",
        BigInteger,
        ForeignKey("network.network_id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("version_number", Integer, primary_key=True),
    Column("parent_version_number", Integer, nullable=True),
    Column("ancestors", ARRAY(Integer), nullable=False),
    Column("title", Text, nullable=False),
    Column("description", Text, nullable=False, server_default=""),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("last_accessed_at", DateTime(timezone=True), nullable=False),
    Column("authoring_run_id", Text, nullable=True),
    Column("authoring_attempt_id", Text, nullable=True, unique=True),
    Column("restored_from", Text, nullable=True),
    Column("copied_from_project", Text, nullable=True),
    Column("copied_from_network", Text, nullable=True),
    Column("copied_from_version_id", Text, nullable=True),
    Column("authoring_import_id", Text, nullable=True),
    Column("status", Text, nullable=False),
    Column("framework_name", Text, nullable=False),
    Column("network_description", Text, nullable=False),
    Column("metadata", JSONB, nullable=False),
    Column("timesteps", ARRAY(Text), nullable=False),
    ForeignKeyConstraint(
        ["network_id", "parent_version_number"],
        ["version.network_id", "version.version_number"],
        ondelete="RESTRICT",
    ),
    Index(None, "ancestors", postgresql_using="gin"),
)
