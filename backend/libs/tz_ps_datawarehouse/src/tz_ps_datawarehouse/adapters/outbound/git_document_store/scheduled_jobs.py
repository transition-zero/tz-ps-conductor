from __future__ import annotations

import logging

from tz_ps_ports import ScheduledJob, UnknownScheduledJobError

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)

logger = logging.getLogger(__name__)

PACK_REFS_JOB = "pack-warehouse-refs"
PACK_REFS_CRON = "0 0 * * * *"
REPAIR_INDEX_JOB = "repair-network-index"
REPAIR_INDEX_CRON = "0 */5 * * * *"
COLLECT_GARBAGE_JOB = "collect-warehouse-garbage"
# Hourly, so a day missed while the app was closed is caught up within the hour; gc itself
# runs only once a day. At :30, clear of the pack job's packed-refs.lock on the hour.
COLLECT_GARBAGE_CRON = "0 30 * * * *"


class GitScheduledJobs:
    def __init__(self, networks: GitJsonNetworkWarehouse) -> None:
        self._networks = networks

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [
            ScheduledJob(PACK_REFS_JOB, PACK_REFS_CRON),
            ScheduledJob(REPAIR_INDEX_JOB, REPAIR_INDEX_CRON),
            ScheduledJob(COLLECT_GARBAGE_JOB, COLLECT_GARBAGE_CRON),
        ]

    def run_scheduled_job(self, name: str) -> bool:
        if name == PACK_REFS_JOB:
            self._networks.write_packed_refs()
        elif name == REPAIR_INDEX_JOB:
            self._networks.update_index()
        elif name == COLLECT_GARBAGE_JOB:
            self._networks.run_garbage_collection_when_due()
        else:
            raise_logged(logger, UnknownScheduledJobError(name))
        return False
