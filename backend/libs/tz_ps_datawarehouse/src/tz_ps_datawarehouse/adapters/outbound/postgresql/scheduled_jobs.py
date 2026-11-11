from __future__ import annotations

import logging

from tz_ps_ports import ScheduledJob, UnknownScheduledJobError

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.postgresql._deleted_networks import (
    discard_part_of_a_deleted_network,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine

logger = logging.getLogger(__name__)

DELETED_NETWORKS_JOB = "remove-deleted-networks"


class PostgresqlScheduledJobs:
    def __init__(self, started: LoopBoundEngine, deleted_networks_cron: str) -> None:
        self._engine = started.engine
        self._loop_thread = started.loop_thread
        self._deleted_networks_cron = deleted_networks_cron

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [ScheduledJob(DELETED_NETWORKS_JOB, self._deleted_networks_cron)]

    def run_scheduled_job(self, name: str) -> bool:
        if name != DELETED_NETWORKS_JOB:
            raise_logged(logger, UnknownScheduledJobError(name))
        return self._loop_thread.run_until_complete(self._discard_part())

    async def _discard_part(self) -> bool:
        async with self._engine.begin() as connection:
            return await connection.run_sync(discard_part_of_a_deleted_network)
