"""The queries the tests run against DBOS's own system tables.

The table and column names here come from ``dbos/_schemas/system_database.py``, which DBOS
keeps private, so the next major version of the ``dbos>=3,<4`` pin is where they break. No
other test module names them; the durable runner names ``workflow_status`` itself, in the
list of tables its rename moves rows of.
"""

from __future__ import annotations

import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path

from tz_ps_testing.postgresql import (
    build_libpq_environment,
    build_libpq_url,
    get_server_program,
)

_WORKFLOW_STATUS_TABLE = "workflow_status"
_WORKFLOW_ID_COLUMN = "workflow_uuid"
# DBOS keeps its system tables in this schema, and in no schema at all on SQLite.
_SYSTEM_SCHEMA = "dbos"
_ANOTHER_EXECUTOR_ID = "another"


class WorkflowNotInSystemDatabaseError(LookupError):
    def __init__(self, workflow_id: str, database: Path) -> None:
        super().__init__(f"no workflow {workflow_id!r} in {database}")


def list_dbos_workflow_names(url: str) -> list[str]:
    """Reads a PostgreSQL system database through the embedded server's own ``psql``."""
    answer = subprocess.run(
        [
            get_server_program("psql"),
            "--quiet",
            # psql applies ~/.psqlrc after the command line, so a `\pset` there would
            # put a header and a row count into the answer.
            "--no-psqlrc",
            "--no-align",
            "--tuples-only",
            f"--command=SELECT name FROM {_SYSTEM_SCHEMA}.{_WORKFLOW_STATUS_TABLE}",
            build_libpq_url(url),
        ],
        check=True,
        # stdout only, so PostgreSQL's own error still reaches pytest.
        stdout=subprocess.PIPE,
        text=True,
        env=build_libpq_environment(),
    )
    # splitlines, not split: a workflow DBOS names explicitly can hold a space.
    return answer.stdout.splitlines()


def update_workflow_to_another_executor(database: Path, workflow_id: str) -> None:
    """Hands the workflow to an executor id nothing answers to, as if another process,
    live or stopped, ran it."""
    statement = (
        f"UPDATE {_WORKFLOW_STATUS_TABLE} SET executor_id = ? WHERE {_WORKFLOW_ID_COLUMN} = ?"
    )
    with closing(sqlite3.connect(database)) as connection, connection:
        changed = connection.execute(statement, (_ANOTHER_EXECUTOR_ID, workflow_id)).rowcount
    if changed != 1:
        raise WorkflowNotInSystemDatabaseError(workflow_id, database)
