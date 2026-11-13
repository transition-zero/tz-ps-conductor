from __future__ import annotations

from tz_ps_datawarehouse import StorageConfig, find_workflows_url

WORKFLOWS_DATABASE = "dbos"


def build_workflows_url(storage: StorageConfig) -> str:
    """A ``POSTGRESQL`` warehouse's own database, where DBOS keeps its tables in the ``dbos``
    schema; every other kind gets a SQLite database of its own under the state directory, so
    DBOS's row garbage collection cannot reach the job records."""
    return find_workflows_url(storage) or storage.build_url(WORKFLOWS_DATABASE)
