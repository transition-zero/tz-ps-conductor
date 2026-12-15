"""The tables of the PostgreSQL warehouse and its run store, as the adapters query them.
Only the revisions in ``postgresql/_migrations`` create or change them."""

from __future__ import annotations

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    Double,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    MetaData,
    Table,
    Text,
    UniqueConstraint,
    case,
    collate,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from tz_ps_models import UNASSIGNED_PROJECT_TOKEN

from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import (
    LIVE_RUN_OF_A_STORED_WORKFLOW,
)

METADATA = MetaData(
    naming_convention={
        "ix": "ix_%(table_name)s_%(column_0_N_name)s",
        "uq": "uq_%(table_name)s_%(column_0_N_name)s",
        "fk": "fk_%(table_name)s_%(column_0_N_name)s",
        "pk": "pk_%(table_name)s",
        "ck": "ck_%(table_name)s_%(constraint_name)s",
    }
)


AUTHORING_RUN_FOREIGN_KEY = "fk_version_authoring_run_id"

PROJECT = Table(
    "project",
    METADATA,
    Column("project_id", BigInteger, Identity(always=True), primary_key=True),
    # The empty name is the unassigned project. The first revision writes it, and the
    # warehouse deletes it on opening while it holds no network.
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
    # Null once the network is deleted: no read finds it, and a scheduled job removes its rows.
    Column("project_id", BigInteger, ForeignKey("project.project_id"), nullable=True),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("current_version_number", Integer, nullable=False),
    # The number the last save took; a save takes the next, so a deleted number stays unused.
    Column("last_version_number", Integer, nullable=False),
    # The created_at of the version that current_version_number names.
    Column("current_created_at", DateTime(timezone=True), nullable=False),
    UniqueConstraint("project_id", "name"),
)

Index("ix_network_current_created_at", NETWORK.c.current_created_at.desc(), NETWORK.c.network_id)
Index("ix_network_project_current_created_at", NETWORK.c.project_id, NETWORK.c.current_created_at)
Index("ix_network_project_name_c", NETWORK.c.project_id, collate(NETWORK.c.name, "C"))
Index(
    "ix_project_sort_name_c",
    collate(case((PROJECT.c.name == "", UNASSIGNED_PROJECT_TOKEN), else_=PROJECT.c.name), "C"),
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
    Column(
        "authoring_run_id",
        Text,
        ForeignKey("runs.run_id", name=AUTHORING_RUN_FOREIGN_KEY),
        nullable=True,
    ),
    Column("authoring_attempt_id", Text, nullable=True),
    Column("restored_from", Text, nullable=True),
    Column("copied_from_project", Text, nullable=True),
    Column("copied_from_network", Text, nullable=True),
    Column("copied_from_version_id", Text, nullable=True),
    Column("authoring_import_id", Text, nullable=True),
    Column("authoring_workflow_run_id", Text, nullable=True),
    Column("authoring_step_key", Text, nullable=True),
    Column("status", Text, nullable=False),
    Column("framework_name", Text, nullable=False),
    Column("network_description", Text, nullable=False),
    Column("metadata", JSONB, nullable=False),
    Column("timesteps", ARRAY(Text), nullable=False),
    Column("constraints", JSONB, nullable=False),
    Column("derived_values", JSONB, nullable=False),
    Column("snapshot_weightings", JSONB, nullable=True),
    Column("keyframe_id", BigInteger, nullable=False),
    Column("changes_since_keyframe", Integer, nullable=False),
    ForeignKeyConstraint(
        ["network_id", "parent_version_number"],
        ["version.network_id", "version.version_number"],
        ondelete="RESTRICT",
    ),
    # Checked at commit: a network delete drops a keyframe and its pointer together.
    ForeignKeyConstraint(
        ["keyframe_id", "network_id"],
        ["keyframe.keyframe_id", "keyframe.network_id"],
        deferrable=True,
        initially="DEFERRED",
        use_alter=True,
    ),
    UniqueConstraint("network_id", "authoring_attempt_id"),
    Index(None, "ancestors", postgresql_using="gin"),
    # Each delete of a version or a keyframe looks up the rows that name it through these.
    Index(None, "network_id", "parent_version_number"),
    Index(None, "keyframe_id", "network_id"),
)


def _added_in_a_version() -> tuple[Column[int], ForeignKeyConstraint, Index]:
    return (
        Column("added_in", Integer, nullable=False),
        ForeignKeyConstraint(
            ["network_id", "added_in"],
            ["version.network_id", "version.version_number"],
            ondelete="CASCADE",
        ),
        Index(None, "network_id", "added_in"),
    )


def _build_same_network_row_key(listed: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(
        ["row_id", "network_id"],
        [f"{listed}.row_id", f"{listed}.network_id"],
        ondelete="CASCADE",
    )


def _removal(name: str, removed: str) -> Table:
    """A removal is a row of its own, because two branches can remove one row."""
    return Table(
        name,
        METADATA,
        Column("row_id", BigInteger, primary_key=True),
        Column("removed_in", Integer, primary_key=True),
        Column("network_id", BigInteger, nullable=False),
        _build_same_network_row_key(removed),
        ForeignKeyConstraint(
            ["network_id", "removed_in"],
            ["version.network_id", "version.version_number"],
            ondelete="CASCADE",
        ),
        Index(None, "network_id", "removed_in"),
    )


VERSION_QUERY_ANSWER = Table(
    "version_query_answer",
    METADATA,
    Column("network_id", BigInteger, primary_key=True),
    Column("version_number", Integer, primary_key=True),
    Column("digest", Text, primary_key=True),
    # Text, not JSONB: a read must answer the bytes a write received, and JSONB reorders keys
    # and drops spacing.
    Column("answer", Text, nullable=False),
    # Counts the writes, so the version keeps the answers written last. A write under a
    # digest the version holds takes a fresh number.
    Column("write_order", BigInteger, Identity(always=False), nullable=False),
    ForeignKeyConstraint(
        ["network_id", "version_number"],
        ["version.network_id", "version.version_number"],
        ondelete="CASCADE",
    ),
)

NETWORK_VIEWS = Table(
    "network_views",
    METADATA,
    Column(
        "network_id",
        BigInteger,
        ForeignKey("network.network_id", ondelete="CASCADE"),
        primary_key=True,
    ),
    # Counts the saves. A save is guarded on the count it read.
    Column("write_count", Integer, nullable=False),
    Column("document", JSONB, nullable=False),
)

WORKFLOW = Table(
    "workflow",
    METADATA,
    Column("workflow_id", BigInteger, Identity(always=True), primary_key=True),
    Column("project_id", BigInteger, ForeignKey("project.project_id"), nullable=False),
    Column("name", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    # The current version is always the last: a workflow's history is one straight line.
    Column("current_version_number", Integer, nullable=False),
    Column("current_version_id", Text, nullable=False),
    UniqueConstraint("project_id", "name"),
)

Index("ix_workflow_project_name_c", WORKFLOW.c.project_id, collate(WORKFLOW.c.name, "C"))

WORKFLOW_VERSION = Table(
    "workflow_version",
    METADATA,
    Column(
        "workflow_id",
        BigInteger,
        ForeignKey("workflow.workflow_id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("version_number", Integer, primary_key=True),
    Column("version_id", Text, nullable=False),
    Column("title", Text, nullable=False),
    Column("description", Text, nullable=False, server_default=""),
    Column("created_at", DateTime(timezone=True), nullable=False),
    # Names the module in the object store.
    Column("code_hash", Text, nullable=False),
    Column("parent_version_id", Text, nullable=True),
    Column("author", Text, nullable=True),
    Column("restored_from", Text, nullable=True),
    Column("copied_from_project", Text, nullable=True),
    Column("copied_from_workflow", Text, nullable=True),
    Column("copied_from_version_id", Text, nullable=True),
    UniqueConstraint("workflow_id", "version_id"),
)

COMPONENT = Table(
    "component",
    METADATA,
    Column("row_id", BigInteger, Identity(always=True), primary_key=True),
    Column("network_id", BigInteger, nullable=False),
    Column("component_type", Text, nullable=False),
    Column("name", Text, nullable=False),
    *_added_in_a_version(),
    UniqueConstraint("row_id", "network_id"),
    Index(None, "network_id", "component_type", "name"),
)

COMPONENT_REMOVAL = _removal("component_removal", "component")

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

VALUE = Table(
    "value",
    METADATA,
    Column("row_id", BigInteger, Identity(always=True), primary_key=True),
    Column("network_id", BigInteger, nullable=False),
    Column("component_type", Text, nullable=False),
    Column("component_name", Text, nullable=False),
    Column("attribute", Text, nullable=False),
    # An entry of the component's ``unmapped``, which the framework declares nothing about.
    Column("is_unmapped", Boolean, nullable=False),
    Column("is_output", Boolean, nullable=False),
    Column("value_kind", Text, nullable=False),
    Column("number_value", Double, nullable=True),
    # Beside ``number_value`` for an integer, which a float would round past 2**53.
    Column("integer_value", BigInteger, nullable=True),
    Column("text_value", Text, nullable=True),
    Column("boolean_value", Boolean, nullable=True),
    Column("curve_x", ARRAY(Double), nullable=True),
    Column("values", ARRAY(Double), nullable=True),
    # Read in place of ``cardinality("values")``, which loads the whole series from TOAST.
    Column("length", Integer, nullable=True),
    *_added_in_a_version(),
    UniqueConstraint("row_id", "network_id"),
    Index(None, "network_id", "component_type", "component_name", "attribute"),
    Index(None, "attribute", "number_value"),
    Index(None, "attribute", "text_value"),
    CheckConstraint(_VALUE_KIND_FILLS_ITS_COLUMNS, name="value_kind"),
    CheckConstraint(_SERIES_HOLDS_ITS_LENGTH, name="length"),
)

VALUE_REMOVAL = _removal("value_removal", "value")

KEYFRAME = Table(
    "keyframe",
    METADATA,
    Column("keyframe_id", BigInteger, Identity(always=True), primary_key=True),
    Column(
        "network_id",
        BigInteger,
        ForeignKey("network.network_id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("version_number", Integer, nullable=False),
    UniqueConstraint("keyframe_id", "network_id"),
    UniqueConstraint("network_id", "version_number"),
    # Checked at commit: the first version's keyframe is written before its version row.
    ForeignKeyConstraint(
        ["network_id", "version_number"],
        ["version.network_id", "version.version_number"],
        ondelete="CASCADE",
        deferrable=True,
        initially="DEFERRED",
    ),
)


def _build_keyframe_rows(name: str, listed: str) -> Table:
    return Table(
        name,
        METADATA,
        Column("keyframe_id", BigInteger, primary_key=True),
        Column("row_id", BigInteger, primary_key=True, index=True),
        Column("network_id", BigInteger, nullable=False),
        ForeignKeyConstraint(
            ["keyframe_id", "network_id"],
            ["keyframe.keyframe_id", "keyframe.network_id"],
            ondelete="CASCADE",
        ),
        _build_same_network_row_key(listed),
    )


KEYFRAME_COMPONENT = _build_keyframe_rows("keyframe_component", "component")

KEYFRAME_VALUE = _build_keyframe_rows("keyframe_value", "value")

# Rows a DuckDB session wrote through its own connection, for the application's
# transaction to move into ``value``; a killed process can leave its rows here.
STAGING_VALUE = Table(
    "staging_value",
    METADATA,
    Column("staging_key", Text, primary_key=True),
    Column("component_type", Text, primary_key=True),
    Column("component_name", Text, primary_key=True),
    Column("attribute", Text, primary_key=True),
    Column("values", ARRAY(Double), nullable=False),
    Column("staged_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
)

RUNS = Table(
    "runs",
    METADATA,
    Column("sequence", BigInteger, Identity(always=True), primary_key=True),
    Column("run_id", Text, nullable=False, unique=True),
    # A kind's columns are null for every other kind.
    Column("input_kind", Text, nullable=False),
    Column("network_project", Text, nullable=True),
    Column("network_name", Text, nullable=True),
    Column("network_version_id", Text, nullable=True),
    Column("input_framework", Text, nullable=True),
    Column("input_topology_key", Text, nullable=True),
    Column("input_series_key", Text, nullable=True),
    Column("input_run_values_key", Text, nullable=True),
    Column("target_kind", Text, nullable=False),
    Column("target_topology_key", Text, nullable=True),
    Column("target_series_key", Text, nullable=True),
    Column("target_run_values_key", Text, nullable=True),
    Column("solve_params_json", Text, nullable=False),
    # A run stored before methods ran its framework's default method; revision 0007 says
    # which.
    Column("method", Text, nullable=False, server_default="optimize"),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("output_version_id", Text, nullable=True),
    # Text, so an objective no float can hold keeps its ExtendedFloat sentinel.
    Column("objective", Text, nullable=True),
    Column("solve_seconds", Double, nullable=True),
    # A JSON array of a success's warnings; null for none.
    Column("warnings", Text, nullable=True),
    Column("idempotency_key", Text, nullable=True, unique=True),
    Index(None, "network_project", "network_name"),
)

JOBS = Table(
    "jobs",
    METADATA,
    Column("sequence", BigInteger, Identity(always=True), primary_key=True),
    Column("job_id", Text, nullable=False, unique=True),
    # No foreign key: `create_job` does not check that its run exists, on either database.
    Column("run_id", Text, nullable=False, index=True),
    Column("status", Text, nullable=False),
    Column("outcome_json", Text, nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("started_at", DateTime(timezone=True), nullable=True),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("workflow_id", Text, nullable=True),
    # A cancel is refused once this is set.
    Column("version_write_started_at", DateTime(timezone=True), nullable=True),
)

RUN_LOG_LINES = Table(
    "run_log_lines",
    METADATA,
    # BY DEFAULT, not ALWAYS: a drop marker takes the seq of the first line it drops.
    Column("seq", BigInteger, Identity(always=False), primary_key=True),
    Column("run_id", Text, nullable=False),
    Column("job_id", Text, nullable=False),
    Column("attempt", Integer, nullable=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Column("source", Text, nullable=False),
    Column("text", Text, nullable=False),
    # Set on the one line that stands for what the cap dropped, and counts them.
    Column("dropped", Integer, nullable=True),
    Index(None, "run_id", "seq"),
    Index(None, "job_id", "attempt", "seq"),
)

RUN_LOG_RESTARTS = Table(
    "run_log_restarts",
    METADATA,
    Column("job_id", Text, primary_key=True),
    Column("attempt", Integer, primary_key=True),
    Column("restart", Integer, nullable=False),
)

IMPORTS = Table(
    "imports",
    METADATA,
    Column("sequence", BigInteger, Identity(always=True), primary_key=True),
    Column("import_id", Text, nullable=False, unique=True),
    Column("project", Text, nullable=False),
    Column("network_name", Text, nullable=False),
    Column("framework", Text, nullable=False),
    Column("format", Text, nullable=False),
    Column("file_name", Text, nullable=False),
    Column("staged_file", Text, nullable=False),
    Column("title", Text, nullable=True),
    Column("description", Text, nullable=True),
    Column("network_description", Text, nullable=True),
    Column("status", Text, nullable=False),
    Column("phase", Text, nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("workflow_id", Text, nullable=True),
    Column("started_at", DateTime(timezone=True), nullable=True),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("version_id", Text, nullable=True),
    Column("failure_reason", Text, nullable=True),
    Column("failure_detail", Text, nullable=True),
    Column("load_failure_reason", Text, nullable=True),
    # JSON text, as on SQLite, so both read each with one codec.
    Column("problems", Text, nullable=True),
    Column("warnings", Text, nullable=True),
    Column("dropped_warnings", Integer, nullable=False, server_default="0"),
    Column("cleaned_up_at", DateTime(timezone=True), nullable=True),
)

EXPORTS = Table(
    "exports",
    METADATA,
    Column("sequence", BigInteger, Identity(always=True), primary_key=True),
    Column("export_id", Text, nullable=False, unique=True),
    Column("project", Text, nullable=False),
    Column("network_name", Text, nullable=False),
    Column("version_id", Text, nullable=False),
    Column("framework", Text, nullable=False),
    Column("format", Text, nullable=False),
    Column("file_name", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("workflow_id", Text, nullable=True),
    Column("started_at", DateTime(timezone=True), nullable=True),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("file_key", Text, nullable=True),
    Column("failure_reason", Text, nullable=True),
    Column("failure_detail", Text, nullable=True),
    # JSON text, as on SQLite, so both read it with one codec.
    Column("problems", Text, nullable=True),
)

WORKFLOW_RUNS = Table(
    "workflow_runs",
    METADATA,
    Column("run_id", Text, primary_key=True),
    Column("code_hash", Text, nullable=False),
    Column("values_json", Text, nullable=False),
    Column("given_variable_names_json", Text, nullable=True),
    Column("steps_json", Text, nullable=False),
    Column("solve_params_json", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("started_at", DateTime(timezone=True), nullable=True),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("note", Text, nullable=True),
    # The durable executor that runs the run; a take-over moves it with a guarded write.
    Column("executor_id", Text, nullable=True),
    Column("is_cancel_requested", Boolean, nullable=False, server_default=false()),
    Column("project", Text, nullable=True),
    Column("workflow_name", Text, nullable=True),
    Column("up_to_step_key", Text, nullable=True),
    Column("from_run_id", Text, nullable=True),
    Column("from_step_key", Text, nullable=True),
    Column("workflow_version_id", Text, nullable=True),
    Column("workflow_first_version_id", Text, nullable=True),
    Column("idempotency_key", Text, nullable=True),
    # The least-recently-used cache of step outputs: a read moves the use, and the sweep
    # marks the deletion with a write guarded on the use it read.
    Column("outputs_used_at", DateTime(timezone=True), nullable=True),
    Column("outputs_deleted_at", DateTime(timezone=True), nullable=True),
    Index("ux_workflow_runs_idempotency_key", "idempotency_key", unique=True),
    Index(
        "ux_workflow_runs_live_workflow",
        "workflow_first_version_id",
        unique=True,
        postgresql_where=text(LIVE_RUN_OF_A_STORED_WORKFLOW),
    ),
)

WORKFLOW_RUN_SAVES = Table(
    "workflow_run_saves",
    METADATA,
    Column("run_id", Text, primary_key=True),
    Column("step_key", Text, primary_key=True),
    Column("network_project", Text, primary_key=True),
    Column("network_name", Text, primary_key=True),
    Column("version_id", Text, nullable=False),
    Column("saved_at", DateTime(timezone=True), nullable=False),
    # The workflow the run ran, kept here so the row outlives the run record.
    Column("project", Text, nullable=True),
    Column("workflow_name", Text, nullable=True),
    Column("workflow_version_id", Text, nullable=True),
)

Index(
    "ix_workflow_run_saves_workflow",
    WORKFLOW_RUN_SAVES.c.project,
    WORKFLOW_RUN_SAVES.c.workflow_name,
    WORKFLOW_RUN_SAVES.c.saved_at,
)

WORKFLOW_STEPS = Table(
    "workflow_steps",
    METADATA,
    Column("sequence", BigInteger, Identity(always=True), primary_key=True),
    Column("run_id", Text, nullable=False),
    Column("step_key", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("started_at", DateTime(timezone=True), nullable=False),
    Column("finished_at", DateTime(timezone=True), nullable=True),
    Column("error_type", Text, nullable=True),
    Column("error_message", Text, nullable=True),
    Column("detail", Text, nullable=True),
    Column("item", Text, nullable=True),
    Column("reused_from_run_id", Text, nullable=True),
    UniqueConstraint("run_id", "step_key"),
    Index("ix_workflow_steps_reused_from", "reused_from_run_id"),
)

Index("ix_workflow_runs_from_run", WORKFLOW_RUNS.c.from_run_id)

EXECUTOR_HEARTBEATS = Table(
    "executor_heartbeats",
    METADATA,
    Column("executor_id", Text, primary_key=True),
    Column("beat_at", Double, nullable=False),
)
