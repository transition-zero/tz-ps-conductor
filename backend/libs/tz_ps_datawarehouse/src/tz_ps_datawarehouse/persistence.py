from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from tz_ps_ports import ScheduledJobs

from tz_ps_datawarehouse.import_store import ImportStore
from tz_ps_datawarehouse.run_store import DurableRunStore
from tz_ps_datawarehouse.warehouse import Warehouse


@dataclass(frozen=True)
class Persistence:
    warehouse: Warehouse
    run_store: DurableRunStore
    import_store: ImportStore
    stop: Callable[[], None]
    """Ends what the backend started for all three, such as the one connection pool they
    share; ``warehouse.stop`` ends nothing of it. Never raises; no call to any part may
    follow it."""

    scheduled_jobs: ScheduledJobs | None = None
    """None for a backend with nothing to run on a schedule."""
