"""``DBOS.destroy()`` does not wait for running workflows, so a scheduled job an app fired
at start-up can outlive the test that started it. Its next checkpoint then reaches the
next test's DBOS before that one launches, and DBOS logs an ERROR into a test that counts
its ERROR lines. The server itself still stops without waiting.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor, wait
from typing import Any, ParamSpec, TypeVar

import pytest
from dbos import DBOS
from dbos import _core as dbos_core
from dbos import _dbos as dbos_internals
from tz_ps_durable_runner.runtime import SCHEDULE_PREFIX, SCHEDULED_PART_PREFIX

P = ParamSpec("P")
T = TypeVar("T")

# A scheduled job in a test runs one short part, so this catches only a hang.
_DRAIN_SECONDS = 30.0

# DBOS names the thread that hands each queue's claimed workflows over so.
_QUEUE_THREAD_PREFIX = "queue-worker-"


def configure_the_stop_to_let_scheduled_jobs_end(patch: pytest.MonkeyPatch) -> None:
    patch.setattr(dbos_internals, "ThreadPoolExecutor", _ScheduledJobTrackingExecutor)
    patch.setattr(DBOS, "destroy", classmethod(_build_draining_destroy(DBOS.destroy)))


class _ScheduledJobTrackingExecutor(ThreadPoolExecutor):
    """Holds a scheduled job's part from the moment DBOS hands it over, because DBOS counts
    a workflow as active only once the thread begins it."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._lock = threading.Lock()
        self._scheduled_job_parts: list[Future[Any]] = []

    def submit(self, fn: Callable[P, T], /, *args: P.args, **kwargs: P.kwargs) -> Future[T]:
        future = super().submit(fn, *args, **kwargs)
        # DBOS runs every synchronous workflow through this, the workflow's status second.
        if fn is dbos_core._execute_workflow_wthread and _is_a_scheduled_job(args[1]):
            with self._lock:
                self._scheduled_job_parts.append(future)
        return future

    def list_scheduled_job_parts(self) -> list[Future[Any]]:
        with self._lock:
            return list(self._scheduled_job_parts)


def _is_a_scheduled_job(status: Any) -> bool:
    workflow_id: str = status["workflow_uuid"]
    return workflow_id.startswith((SCHEDULE_PREFIX, SCHEDULED_PART_PREFIX))


def _is_a_queue_thread_of(thread: threading.Thread, dbos: DBOS) -> bool:
    """An earlier DBOS whose database is gone leaves a queue's thread retrying it for good,
    and a join of that thread would cost every later stop in the process the whole wait.
    DBOS starts a queue's thread with itself among the arguments."""
    if not thread.name.startswith(_QUEUE_THREAD_PREFIX):
        return False
    arguments: tuple[Any, ...] | None = getattr(thread, "_args", None)
    if arguments is None:
        # Thread.run deletes them as the thread ends, so whichever DBOS it served, its join
        # is short.
        return True
    if not any(isinstance(argument, DBOS) for argument in arguments):
        raise TypeError(
            "DBOS no longer passes itself to a queue's thread, so the drain cannot tell "
            "which queues to wait for"
        )
    return any(argument is dbos for argument in arguments)


def _build_draining_destroy(destroy: Callable[..., None]) -> Callable[..., None]:
    def _stop_after_the_scheduled_jobs(cls: type[DBOS], **kwargs: Any) -> None:
        dbos = dbos_internals._dbos_global_instance
        try:
            if dbos is not None:
                _stop_the_queues_once_their_scheduled_jobs_end(dbos)
        finally:
            destroy(**kwargs)

    return _stop_after_the_scheduled_jobs


def _stop_the_queues_once_their_scheduled_jobs_end(dbos: DBOS) -> None:
    # The same stop the destroy begins with: the queues claim no further part.
    for event in dbos.background_thread_stop_events:
        event.set()
    deadline = time.monotonic() + _DRAIN_SECONDS
    for thread in threading.enumerate():
        # A queue's thread not yet begun cannot be joined, and finds the stop set before it
        # claims anything.
        if _is_a_queue_thread_of(thread, dbos) and thread.is_alive():
            thread.join(max(0.0, deadline - time.monotonic()))
    executor = dbos._executor_field
    if executor is None:
        return
    if not isinstance(executor, _ScheduledJobTrackingExecutor):
        raise TypeError(
            "DBOS no longer builds its workflow pool from dbos._dbos.ThreadPoolExecutor, "
            "so the drain sees no scheduled job"
        )
    wait(executor.list_scheduled_job_parts(), timeout=max(0.0, deadline - time.monotonic()))
