from __future__ import annotations

from tz_ps_datawarehouse import StorageConfig

WORKFLOWS_DATABASE = "dbos"


def build_workflows_url(storage: StorageConfig) -> str:
    """DBOS gets its own database under the shared state directory, so its row garbage
    collection cannot reach the job records."""
    return storage.build_url(WORKFLOWS_DATABASE)
