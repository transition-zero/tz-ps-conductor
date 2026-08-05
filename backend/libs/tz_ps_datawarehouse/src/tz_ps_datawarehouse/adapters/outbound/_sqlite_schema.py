"""The jobs table.

``outcome_json`` holds the Pydantic ``Outcome`` verbatim, so ``FailureReason`` and
``ResultRef`` survive a restart intact; DBOS's own workflow status can express
neither.
"""

from __future__ import annotations

from sqlalchemy import Column, Integer, MetaData, String, Table, Text

METADATA = MetaData()

JOBS = Table(
    "jobs",
    METADATA,
    # Insertion order for list_jobs(). The primary key because only an integer one
    # autoincrements on SQLite; created_at cannot order rows sharing a microsecond,
    # and a clock adjustment would reorder history already written.
    Column("sequence", Integer, primary_key=True, autoincrement=True),
    Column("job_id", String, nullable=False, unique=True),
    Column("status", String, nullable=False),
    Column("outcome_json", Text, nullable=True),
    # Which stored network the run is for; null for a model that was never saved.
    Column("network_json", Text, nullable=True),
    # Unique, so two concurrent claims on one key are settled by the database rather
    # than by a lock only one process holds.
    Column("idempotency_key", String, nullable=True, unique=True),
    Column("created_at", String, nullable=False),
    # The workflow currently carrying this job. Distinct from job_id because a
    # re-dispatch forks a new workflow, and DBOS chooses the forked id.
    Column("workflow_id", String, nullable=True),
)
