"""the schema: the warehouse, the run store and the import store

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

_LINEAGE = (("component", "component_removal"), ("value", "value_removal"))


def upgrade() -> None:
    _create_project()
    _create_project_alias()
    _create_network()
    _create_runs()
    _create_jobs()
    _create_version()
    _create_component()
    _create_value()
    for removed, removal in _LINEAGE:
        _create_removal(removal, removed)
    _create_keyframe()
    for listed, _ in _LINEAGE:
        _create_keyframe_rows(f"keyframe_{listed}", listed)
    _create_version_keyframe_key()
    _create_staging_value()
    _create_run_log_lines()
    _create_run_log_restarts()
    _create_imports()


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
        sa.Column("current_version_number", sa.Integer(), nullable=False),
        sa.Column("last_version_number", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"], ["project.project_id"], name=op.f("fk_network_project_id")
        ),
        sa.PrimaryKeyConstraint("network_id", name=op.f("pk_network")),
        sa.UniqueConstraint("project_id", "name", name=op.f("uq_network_project_id_name")),
    )


def _create_runs() -> None:
    op.create_table(
        "runs",
        sa.Column("sequence", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("run_id", sa.Text(), nullable=False),
        sa.Column("network_project", sa.Text(), nullable=True),
        sa.Column("network_name", sa.Text(), nullable=True),
        sa.Column("network_version_id", sa.Text(), nullable=True),
        sa.Column("solve_params_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("output_version_id", sa.Text(), nullable=True),
        sa.Column("objective", sa.Text(), nullable=True),
        sa.Column("solve_seconds", sa.Double(), nullable=True),
        sa.Column("idempotency_key", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("sequence", name=op.f("pk_runs")),
        sa.UniqueConstraint("run_id", name=op.f("uq_runs_run_id")),
        sa.UniqueConstraint("idempotency_key", name=op.f("uq_runs_idempotency_key")),
    )
    op.create_index(
        op.f("ix_runs_network_project_network_name"), "runs", ["network_project", "network_name"]
    )


def _create_jobs() -> None:
    op.create_table(
        "jobs",
        sa.Column("sequence", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("job_id", sa.Text(), nullable=False),
        sa.Column("run_id", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("outcome_json", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("workflow_id", sa.Text(), nullable=True),
        sa.Column("version_write_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("sequence", name=op.f("pk_jobs")),
        sa.UniqueConstraint("job_id", name=op.f("uq_jobs_job_id")),
    )
    op.create_index(op.f("ix_jobs_run_id"), "jobs", ["run_id"])


def _create_version() -> None:
    op.create_table(
        "version",
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("parent_version_number", sa.Integer(), nullable=True),
        sa.Column("ancestors", postgresql.ARRAY(sa.Integer()), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_accessed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("authoring_run_id", sa.Text(), nullable=True),
        sa.Column("authoring_attempt_id", sa.Text(), nullable=True),
        sa.Column("restored_from", sa.Text(), nullable=True),
        sa.Column("copied_from_project", sa.Text(), nullable=True),
        sa.Column("copied_from_network", sa.Text(), nullable=True),
        sa.Column("copied_from_version_id", sa.Text(), nullable=True),
        sa.Column("authoring_import_id", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("framework_name", sa.Text(), nullable=False),
        sa.Column("network_description", sa.Text(), nullable=False),
        sa.Column("metadata", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("timesteps", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("constraints", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("keyframe_id", sa.BigInteger(), nullable=False),
        sa.Column("changes_since_keyframe", sa.Integer(), nullable=False),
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
            ["authoring_run_id"], ["runs.run_id"], name=op.f("fk_version_authoring_run_id")
        ),
        sa.PrimaryKeyConstraint("network_id", "version_number", name=op.f("pk_version")),
        sa.UniqueConstraint(
            "network_id",
            "authoring_attempt_id",
            name=op.f("uq_version_network_id_authoring_attempt_id"),
        ),
    )
    op.create_index(op.f("ix_version_ancestors"), "version", ["ancestors"], postgresql_using="gin")


def _build_added_in(table: str) -> tuple[sa.Column[int], sa.ForeignKeyConstraint]:
    return (
        sa.Column("added_in", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id", "added_in"],
            ["version.network_id", "version.version_number"],
            name=op.f(f"fk_{table}_network_id_added_in"),
            ondelete="CASCADE",
        ),
    )


def _create_component() -> None:
    op.create_table(
        "component",
        sa.Column("row_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        *_build_added_in("component"),
        sa.PrimaryKeyConstraint("row_id", name=op.f("pk_component")),
        sa.UniqueConstraint("row_id", "network_id", name=op.f("uq_component_row_id_network_id")),
    )
    op.create_index(
        op.f("ix_component_network_id_added_in"), "component", ["network_id", "added_in"]
    )
    op.create_index(
        op.f("ix_component_network_id_component_type_name"),
        "component",
        ["network_id", "component_type", "name"],
    )


_VALUE_KIND_FILLS_ITS_COLUMNS = (
    "CASE value_kind"
    " WHEN 'scalar' THEN num_nonnulls(number_value, text_value, boolean_value) = 1"
    " AND (integer_value IS NULL OR number_value IS NOT NULL)"
    ' AND num_nonnulls(curve_x, "values") = 0'
    " WHEN 'constant' THEN number_value IS NOT NULL"
    ' AND num_nonnulls(integer_value, text_value, boolean_value, curve_x, "values") = 0'
    " WHEN 'curve' THEN num_nonnulls(curve_x, \"values\") = 2"
    " AND num_nonnulls(number_value, integer_value, text_value, boolean_value) = 0"
    " WHEN 'series' THEN \"values\" IS NOT NULL"
    " AND num_nonnulls(number_value, integer_value, text_value, boolean_value, curve_x) = 0"
    " ELSE false END"
)

_SERIES_HOLDS_ITS_LENGTH = (
    "length IS NOT DISTINCT FROM CASE value_kind WHEN 'series' THEN cardinality(\"values\") END"
)


def _create_value() -> None:
    op.create_table(
        "value",
        sa.Column("row_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("component_name", sa.Text(), nullable=False),
        sa.Column("attribute", sa.Text(), nullable=False),
        sa.Column("is_unmapped", sa.Boolean(), nullable=False),
        sa.Column("is_output", sa.Boolean(), nullable=False),
        sa.Column("value_kind", sa.Text(), nullable=False),
        sa.Column("number_value", sa.Double(), nullable=True),
        sa.Column("integer_value", sa.BigInteger(), nullable=True),
        sa.Column("text_value", sa.Text(), nullable=True),
        sa.Column("boolean_value", sa.Boolean(), nullable=True),
        sa.Column("curve_x", postgresql.ARRAY(sa.Double()), nullable=True),
        sa.Column("values", postgresql.ARRAY(sa.Double()), nullable=True),
        sa.Column("length", sa.Integer(), nullable=True),
        *_build_added_in("value"),
        sa.PrimaryKeyConstraint("row_id", name=op.f("pk_value")),
        sa.UniqueConstraint("row_id", "network_id", name=op.f("uq_value_row_id_network_id")),
        sa.CheckConstraint(_VALUE_KIND_FILLS_ITS_COLUMNS, name=op.f("ck_value_value_kind")),
        sa.CheckConstraint(_SERIES_HOLDS_ITS_LENGTH, name=op.f("ck_value_length")),
    )
    op.create_index(op.f("ix_value_attribute_number_value"), "value", ["attribute", "number_value"])
    op.create_index(op.f("ix_value_attribute_text_value"), "value", ["attribute", "text_value"])
    op.create_index(op.f("ix_value_network_id_added_in"), "value", ["network_id", "added_in"])
    op.create_index(
        op.f("ix_value_network_id_component_type_component_name_attribute"),
        "value",
        ["network_id", "component_type", "component_name", "attribute"],
    )


def _build_same_network_row_key(table: str, listed: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["row_id", "network_id"],
        [f"{listed}.row_id", f"{listed}.network_id"],
        name=op.f(f"fk_{table}_row_id_network_id"),
        ondelete="CASCADE",
    )


def _create_removal(table: str, removed: str) -> None:
    op.create_table(
        table,
        sa.Column("row_id", sa.BigInteger(), nullable=False),
        sa.Column("removed_in", sa.Integer(), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id", "removed_in"],
            ["version.network_id", "version.version_number"],
            name=op.f(f"fk_{table}_network_id_removed_in"),
            ondelete="CASCADE",
        ),
        _build_same_network_row_key(table, removed),
        sa.PrimaryKeyConstraint("row_id", "removed_in", name=op.f(f"pk_{table}")),
    )
    op.create_index(op.f(f"ix_{table}_network_id_removed_in"), table, ["network_id", "removed_in"])


def _create_keyframe() -> None:
    op.create_table(
        "keyframe",
        sa.Column("keyframe_id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["network_id"],
            ["network.network_id"],
            name=op.f("fk_keyframe_network_id"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["network_id", "version_number"],
            ["version.network_id", "version.version_number"],
            name=op.f("fk_keyframe_network_id_version_number"),
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.PrimaryKeyConstraint("keyframe_id", name=op.f("pk_keyframe")),
        sa.UniqueConstraint(
            "keyframe_id", "network_id", name=op.f("uq_keyframe_keyframe_id_network_id")
        ),
        sa.UniqueConstraint(
            "network_id", "version_number", name=op.f("uq_keyframe_network_id_version_number")
        ),
    )


def _create_keyframe_rows(table: str, listed: str) -> None:
    op.create_table(
        table,
        sa.Column("keyframe_id", sa.BigInteger(), nullable=False),
        sa.Column("row_id", sa.BigInteger(), nullable=False),
        sa.Column("network_id", sa.BigInteger(), nullable=False),
        _build_same_network_row_key(table, listed),
        sa.ForeignKeyConstraint(
            ["keyframe_id", "network_id"],
            ["keyframe.keyframe_id", "keyframe.network_id"],
            name=op.f(f"fk_{table}_keyframe_id_network_id"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("keyframe_id", "row_id", name=op.f(f"pk_{table}")),
    )
    op.create_index(op.f(f"ix_{table}_row_id"), table, ["row_id"])


def _create_version_keyframe_key() -> None:
    op.create_foreign_key(
        op.f("fk_version_keyframe_id_network_id"),
        "version",
        "keyframe",
        ["keyframe_id", "network_id"],
        ["keyframe_id", "network_id"],
        deferrable=True,
        initially="DEFERRED",
    )


def _create_staging_value() -> None:
    op.create_table(
        "staging_value",
        sa.Column("staging_key", sa.Text(), nullable=False),
        sa.Column("component_type", sa.Text(), nullable=False),
        sa.Column("component_name", sa.Text(), nullable=False),
        sa.Column("attribute", sa.Text(), nullable=False),
        sa.Column("values", postgresql.ARRAY(sa.Double()), nullable=False),
        sa.Column(
            "staged_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint(
            "staging_key",
            "component_type",
            "component_name",
            "attribute",
            name=op.f("pk_staging_value"),
        ),
    )


def _create_run_log_lines() -> None:
    op.create_table(
        "run_log_lines",
        sa.Column("seq", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("run_id", sa.Text(), nullable=False),
        sa.Column("job_id", sa.Text(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("dropped", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("seq", name=op.f("pk_run_log_lines")),
    )
    op.create_index(op.f("ix_run_log_lines_run_id_seq"), "run_log_lines", ["run_id", "seq"])
    op.create_index(
        op.f("ix_run_log_lines_job_id_attempt_seq"), "run_log_lines", ["job_id", "attempt", "seq"]
    )


def _create_run_log_restarts() -> None:
    op.create_table(
        "run_log_restarts",
        sa.Column("job_id", sa.Text(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("restart", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("job_id", "attempt", name=op.f("pk_run_log_restarts")),
    )


def _create_imports() -> None:
    op.create_table(
        "imports",
        sa.Column("sequence", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("import_id", sa.Text(), nullable=False),
        sa.Column("project", sa.Text(), nullable=False),
        sa.Column("network_name", sa.Text(), nullable=False),
        sa.Column("framework", sa.Text(), nullable=False),
        sa.Column("file_name", sa.Text(), nullable=False),
        sa.Column("staged_file", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("workflow_id", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("version_id", sa.Text(), nullable=True),
        sa.Column("failure_reason", sa.Text(), nullable=True),
        sa.Column("failure_detail", sa.Text(), nullable=True),
        sa.Column("load_failure_reason", sa.Text(), nullable=True),
        sa.Column("warnings", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("sequence", name=op.f("pk_imports")),
        sa.UniqueConstraint("import_id", name=op.f("uq_imports_import_id")),
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_version_keyframe_id_network_id"), "version", type_="foreignkey")
    for table in (
        "imports",
        "run_log_restarts",
        "run_log_lines",
        "staging_value",
        "keyframe_value",
        "keyframe_component",
        "keyframe",
        "value_removal",
        "component_removal",
        "value",
        "component",
        "version",
        "jobs",
        "runs",
        "network",
        "project_alias",
        "project",
    ):
        op.drop_table(table)
