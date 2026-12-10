"""``DBOS.destroy()`` does not wait for running workflows, so a scheduled job an app fired
at start-up can outlive the test that started it. Its next checkpoint then reaches the
next test's DBOS before that one launches, and DBOS logs an ERROR into a test that counts
its ERROR lines. The server itself still stops without waiting.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

from dbos import DBOS
from dbos import _dbos as dbos_internals
from tz_ps_durable_runner.runtime import SCHEDULE_PREFIX, SCHEDULED_PART_PREFIX

# A scheduled job in a test runs one short part, so this catches only a hang.
_DRAIN_SECONDS = 30.0

_POLL_SECONDS = 0.02


def build_draining_destroy(destroy: Callable[..., None]) -> Callable[..., None]:
    def _stop_after_the_scheduled_jobs(cls: type[DBOS], **kwargs: Any) -> None:
        dbos = dbos_internals._dbos_global_instance
        if dbos is not None:
            # The same stop the destroy begins with: the queues dispatch no further part.
            for event in dbos.background_thread_stop_events:
                event.set()
            deadline = time.monotonic() + _DRAIN_SECONDS
            while _is_a_scheduled_job_running(dbos) and time.monotonic() < deadline:
                time.sleep(_POLL_SECONDS)
        destroy(**kwargs)

    return _stop_after_the_scheduled_jobs


def _is_a_scheduled_job_running(dbos: DBOS) -> bool:
    return any(
        workflow_id.startswith((SCHEDULE_PREFIX, SCHEDULED_PART_PREFIX))
        for workflow_id in dbos._active_workflows_set.activeList()
    )
