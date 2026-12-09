"""``outcome_json`` holds the Pydantic ``Outcome`` verbatim, so ``FailureReason``
and its detail survive a restart intact; DBOS's own workflow status can express
neither.
"""

from __future__ import annotations

from sqlalchemy import (
    Boolean,
    Column,
    Float,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    UniqueConstraint,
    false,
    text,
)

from tz_ps_datawarehouse.adapters.outbound._workflow_run_statements import (
    LIVE_RUN_OF_A_STORED_WORKFLOW,
)

METADATA = MetaData()

RUNS = Table(
    "runs",
    METADATA,
    # Insertion order for list(). The primary key because only an integer one
    # autoincrements on SQLite.
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("run_id", String, nullable=False, unique=True),
    # Each field of a run's input and target is a column of its own, and a kind's columns
    # are null for every other kind.
    Column("input_kind", String, nullable=False),
    # Which stored network and version the solve is for, spelled out rather than kept
    # as a serialized NetworkRef: listing a network's runs compares these, and against
    # JSON that comparison would stop matching every stored row the day NetworkRef
    # gains a field. All three are set together, or all three are null for a handover
    # input.
    Column("network_project", String, nullable=True),
    Column("network_name", String, nullable=True),
    Column("network_version_id", String, nullable=True),
    Column("input_framework", String, nullable=True),
    Column("input_topology_key", String, nullable=True),
    Column("input_series_key", String, nullable=True),
    Column("input_run_values_key", String, nullable=True),
    Column("target_kind", String, nullable=False),
    Column("target_topology_key", String, nullable=True),
    Column("target_series_key", String, nullable=True),
    Column("target_run_values_key", String, nullable=True),
    Column("solve_params_json", Text, nullable=False),
    # A run stored before methods ran its framework's default method; revision 0017 says
    # which.
    Column("method", String, nullable=False, server_default="optimize"),
    Column("created_at", String, nullable=False),
    # Set once the results are readable, so this being present is what says a run
    # produced results.
    Column("finished_at", String, nullable=True),
    # The network version this run authored. Null until it reaches a terminal
    # outcome, and for a run with no ``NewVersionTarget``.
    Column("output_version_id", String, nullable=True),
    # Text, because an objective no float can hold is kept as its ExtendedFloat sentinel,
    # and SQLite stores a NaN REAL as NULL.
    Column("objective", String, nullable=True),
    Column("solve_seconds", Float, nullable=True),
    # A JSON array of a success's warnings; null for none.
    Column("warnings", Text, nullable=True),
    # Unique, so two concurrent claims on one key are settled by the database rather
    # than by a lock only one process holds.
    Column("idempotency_key", String, nullable=True, unique=True),
    # The workflow run whose step this solve is; null for a network run.
    Column("workflow_run_id", String, nullable=True),
    Index("ix_runs_network", "network_project", "network_name"),
    Index("ix_runs_workflow_run", "workflow_run_id"),
)

JOBS = Table(
    "jobs",
    METADATA,
    # Insertion order for list_jobs(). The primary key because only an integer one
    # autoincrements on SQLite.
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("job_id", String, nullable=False, unique=True),
    # The run this job is one attempt at. Not a foreign key: SQLite enforces those
    # only with a per-connection pragma, so the constraint would hold or not depending
    # on how the database was opened.
    Column("run_id", String, nullable=False, index=True),
    Column("status", String, nullable=False),
    Column("outcome_json", Text, nullable=True),
    Column("created_at", String, nullable=False),
    Column("started_at", String, nullable=True),
    Column("finished_at", String, nullable=True),
    # The workflow currently carrying this job. Distinct from job_id because a
    # re-dispatch forks a new workflow, and DBOS chooses the forked id.
    Column("workflow_id", String, nullable=True),
    # A cancel is refused once this is set.
    Column("version_write_started_at", String, nullable=True),
)

RUN_LOG_LINES = Table(
    "run_log_lines",
    METADATA,
    # The read cursor. AUTOINCREMENT, or SQLite reuses the numbers of the newest rows
    # once a restart deletes them, and a reader past them would miss the lines written
    # again.
    Column("seq", Integer, primary_key=True, autoincrement=True),
    Column("run_id", String, nullable=False),
    Column("job_id", String, nullable=False),
    Column("attempt", Integer, nullable=False),
    Column("at", String, nullable=False),
    Column("source", String, nullable=False),
    Column("text", Text, nullable=False),
    # Set on the one line that stands for what the cap dropped, and counts them.
    Column("dropped", Integer, nullable=True),
    Index("ix_run_log_lines_run", "run_id", "seq"),
    Index("ix_run_log_lines_attempt", "job_id", "attempt", "seq"),
    sqlite_autoincrement=True,
)

RUN_LOG_RESTARTS = Table(
    "run_log_restarts",
    METADATA,
    Column("job_id", String, primary_key=True),
    Column("attempt", Integer, primary_key=True),
    Column("restart", Integer, nullable=False),
)

IMPORTS = Table(
    "imports",
    METADATA,
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("import_id", String, nullable=False, unique=True),
    Column("project", String, nullable=False),
    Column("network_name", String, nullable=False),
    Column("framework", String, nullable=False),
    Column("format", String, nullable=False),
    Column("file_name", String, nullable=False),
    Column("staged_file", String, nullable=False),
    Column("title", String, nullable=True),
    Column("description", Text, nullable=True),
    Column("network_description", Text, nullable=True),
    Column("status", String, nullable=False),
    Column("phase", String, nullable=True),
    Column("created_at", String, nullable=False),
    Column("workflow_id", String, nullable=True),
    Column("started_at", String, nullable=True),
    Column("finished_at", String, nullable=True),
    Column("version_id", String, nullable=True),
    Column("failure_reason", String, nullable=True),
    Column("failure_detail", Text, nullable=True),
    Column("load_failure_reason", String, nullable=True),
    Column("problems", Text, nullable=True),
    Column("warnings", Text, nullable=True),
    Column("dropped_warnings", Integer, nullable=False, server_default="0"),
    Column("cleaned_up_at", String, nullable=True),
)

EXPORTS = Table(
    "exports",
    METADATA,
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("export_id", String, nullable=False, unique=True),
    Column("project", String, nullable=False),
    Column("network_name", String, nullable=False),
    Column("version_id", String, nullable=False),
    Column("framework", String, nullable=False),
    Column("format", String, nullable=False),
    Column("file_name", String, nullable=False),
    Column("status", String, nullable=False),
    Column("created_at", String, nullable=False),
    Column("workflow_id", String, nullable=True),
    Column("started_at", String, nullable=True),
    Column("finished_at", String, nullable=True),
    Column("file_key", String, nullable=True),
    Column("failure_reason", String, nullable=True),
    Column("failure_detail", Text, nullable=True),
    Column("problems", Text, nullable=True),
)

WORKFLOW_RUNS = Table(
    "workflow_runs",
    METADATA,
    Column("run_id", String, primary_key=True),
    Column("code_hash", String, nullable=False),
    Column("values_json", Text, nullable=False),
    Column("status", String, nullable=False),
    Column("created_at", String, nullable=False),
    Column("started_at", String, nullable=True),
    Column("finished_at", String, nullable=True),
    Column("note", Text, nullable=True),
    # The durable executor that runs the run; a take-over moves it with a guarded write.
    Column("executor_id", String, nullable=True),
    Column("steps_json", Text, nullable=False, server_default="[]"),
    Column("solve_params_json", Text, nullable=False, server_default="{}"),
    Column("is_cancel_requested", Boolean, nullable=False, server_default=false()),
    Column("project", String, nullable=True),
    Column("workflow_name", String, nullable=True),
    Column("up_to_step_key", String, nullable=True),
    Column("from_run_id", String, nullable=True),
    Column("from_step_key", String, nullable=True),
    Column("workflow_version_id", String, nullable=True),
    Column("idempotency_key", String, nullable=True),
    # The least-recently-used cache of step outputs: a read moves the use, and the sweep
    # marks the deletion with a write guarded on the use it read.
    Column("outputs_used_at", String, nullable=True),
    Column("outputs_deleted_at", String, nullable=True),
    Index("ix_workflow_runs_from_run", "from_run_id"),
    Index("ux_workflow_runs_idempotency_key", "idempotency_key", unique=True),
    Index(
        "ux_workflow_runs_live_workflow",
        "project",
        "workflow_name",
        unique=True,
        sqlite_where=text(LIVE_RUN_OF_A_STORED_WORKFLOW),
    ),
)

WORKFLOW_RUN_SAVES = Table(
    "workflow_run_saves",
    METADATA,
    Column("run_id", String, primary_key=True),
    Column("step_key", String, primary_key=True),
    Column("network_project", String, primary_key=True),
    Column("network_name", String, primary_key=True),
    Column("version_id", String, nullable=False),
    Column("saved_at", String, nullable=False),
    # The workflow the run ran, kept here so the row outlives the run record.
    Column("project", String, nullable=True),
    Column("workflow_name", String, nullable=True),
)

EXECUTOR_HEARTBEATS = Table(
    "executor_heartbeats",
    METADATA,
    Column("executor_id", String, primary_key=True),
    Column("beat_at", Float, nullable=False),
)

WORKFLOW_REPORTS = Table(
    "workflow_reports",
    METADATA,
    Column("run_id", String, primary_key=True),
    Column("step_key", String, primary_key=True),
    # The whole report as JSON, as its columns and rows differ from workflow to workflow.
    Column("report_json", Text, nullable=False),
    Column("recorded_at", String, nullable=False),
)

WORKFLOW_STEPS = Table(
    "workflow_steps",
    METADATA,
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("run_id", String, nullable=False),
    Column("step_key", String, nullable=False),
    Column("status", String, nullable=False),
    Column("started_at", String, nullable=False),
    Column("finished_at", String, nullable=True),
    Column("error_type", String, nullable=True),
    Column("error_message", Text, nullable=True),
    Column("detail", Text, nullable=True),
    Column("item", Text, nullable=True),
    Column("reused_from_run_id", String, nullable=True),
    Index("ix_workflow_steps_reused_from", "reused_from_run_id"),
    UniqueConstraint("run_id", "step_key"),
)
