"""The queries the tests run against DBOS's own system tables.

The table and column names here come from ``dbos/_schemas/system_database.py``, which DBOS
keeps private, so the next major version of the ``dbos>=3,<4`` pin is where they break. No
other module names them.
"""

from __future__ import annotations

import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path

from tz_ps_testing.postgresql import build_libpq_url, get_server_program

_WORKFLOW_STATUS_TABLE = "workflow_status"
_WORKFLOW_ID_COLUMN = "workflow_uuid"
# DBOS keeps its system tables in this schema, and in no schema at all on SQLite.
_SYSTEM_SCHEMA = "dbos"
_ANOTHER_EXECUTOR_ID = "another"


def list_dbos_workflow_names(url: str) -> list[str]:
    """Reads a PostgreSQL system database through the embedded server's own ``psql``."""
    answer = subprocess.run(
        [
            get_server_program("psql"),
            "--quiet",
            "--no-align",
            "--tuples-only",
            f"--command=SELECT name FROM {_SYSTEM_SCHEMA}.{_WORKFLOW_STATUS_TABLE}",
            build_libpq_url(url),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return answer.stdout.split()


def move_workflow_to_another_executor(database: Path, workflow_id: str) -> None:
    """Hands the workflow to an executor id nothing answers to, as if another process,
    live or stopped, ran it."""
    statement = (
        f"UPDATE {_WORKFLOW_STATUS_TABLE} SET executor_id = ? WHERE {_WORKFLOW_ID_COLUMN} = ?"
    )
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(statement, (_ANOTHER_EXECUTOR_ID, workflow_id))
