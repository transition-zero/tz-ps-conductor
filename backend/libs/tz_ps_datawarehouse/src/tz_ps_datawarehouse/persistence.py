from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from tz_ps_ports import ScheduledJobs

from tz_ps_datawarehouse.export_store import ExportStore
from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
from tz_ps_datawarehouse.import_store import ImportStore
from tz_ps_datawarehouse.run_store import DurableRunStore
from tz_ps_datawarehouse.warehouse import Warehouse
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore


@dataclass(frozen=True)
class Persistence:
    warehouse: Warehouse
    run_store: DurableRunStore
    import_store: ImportStore
    export_store: ExportStore
    workflow_run_store: WorkflowRunStore
    heartbeat_store: ExecutorHeartbeatStore
    stop: Callable[[], None]
    """Ends what the backend started for every part, such as the one connection pool they
    share; ``warehouse.stop`` ends nothing of it. Never raises; no call to any part may
    follow it."""

    scheduled_jobs: ScheduledJobs | None = None
    """None for a backend with nothing to run on a schedule."""

    run_housekeeping: Callable[[], None] | None = None
    """Run once when the server starts, while it holds the root and before it takes a
    write. None for a backend with none. May raise; the server logs that and starts
    anyway."""
