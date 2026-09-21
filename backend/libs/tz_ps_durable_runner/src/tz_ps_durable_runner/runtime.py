"""DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from dbos import DBOS, DBOSConfig, Queue
from tz_ps_models import FailureReason, NetworkRef, Outcome, RecordResult
from tz_ps_ports import (
    Published,
    SolveAttempt,
    SolveSteps,
    SolveTask,
    TransientSolveError,
)

from tz_ps_durable_runner.config import DurableConfig, RetryPolicy
from tz_ps_durable_runner.errors import (
    DurableRuntimeNotLaunchedError,
    PublishFailedError,
    SystemDatabaseMismatchError,
)

APP_NAME = "tz-ps-composer"
QUEUE_NAME = "tz-ps-solve"

# Bump when a step is added, removed, reordered or renamed in solve_durably, or when its
# parameters change: recovery replays by step position and deserializes the recorded
# arguments, and it matches a step by the name DBOS recorded.
# 5: the workflow and its four steps took the names the naming vocabulary asks for, so a
# checkpoint written under 4 names steps this process no longer declares.
APPLICATION_VERSION = "5"

_SUFFIX_LENGTH = 8


class JobCompletion(Protocol):
    """The runner's inbound completion seam, satisfied structurally by ``Runner``.

    An implementer must apply the outcome *and* release whatever is waiting on it.
    """

    def record_outcome(self, job_id: str, outcome: Outcome) -> RecordResult: ...


@dataclass(frozen=True)
class DurableRuntime:
    system_database_url: str
    work: SolveSteps
    config: DurableConfig


_lock = threading.Lock()
# Module-level because ``@DBOS.workflow()`` must decorate a module-level function,
# which cannot close over an injected collaborator; ``None`` means "not launched".
_runtime: DurableRuntime | None = None
_queue: Queue | None = None


def start_durable_runtime(runtime: DurableRuntime) -> None:
    """Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _runtime
    with _lock:
        if _runtime is None:
            _create_queue(runtime.config.worker_concurrency)
            DBOS(config=_dbos_config(runtime.system_database_url))
            DBOS.launch()
        elif runtime.system_database_url != _runtime.system_database_url:
            # DBOS would go on checkpointing to the first database while its caller
            # reads job records from the second.
            raise SystemDatabaseMismatchError(
                _runtime.system_database_url, runtime.system_database_url
            )
        _runtime = runtime


def stop_durable_runtime() -> None:
    global _runtime
    with _lock:
        if _runtime is None:
            return
        # Plain destroy: destroy_registry=True would drop solve_durably's registration,
        # leaving a later start_durable_runtime() with nothing to recover interrupted work into.
        # ``_queue`` is kept for the same reason.
        DBOS.destroy()
        _runtime = None


def find_solve_queue() -> Queue | None:
    return _queue


def build_workflow_id(job_id: str) -> str:
    """Deliberately *not* the job id, only prefixed with it so logs stay greppable.

    Reusing the job id would make a re-dispatch a no-op, since DBOS treats an assigned
    id as an idempotency key.
    """
    return f"{job_id}:{uuid.uuid4().hex[:_SUFFIX_LENGTH]}"


def _create_queue(worker_concurrency: int) -> None:
    """The concurrency comes from config, so the queue cannot be built at import.
    An in-memory queue refuses a later change and rejects a duplicate name, so the
    first start_durable_runtime in a process fixes it.
    """
    global _queue
    if _queue is None:
        _queue = Queue(QUEUE_NAME, worker_concurrency=worker_concurrency)


def _dbos_config(system_database_url: str) -> DBOSConfig:
    return {
        "name": APP_NAME,
        "system_database_url": system_database_url,
        "application_version": APPLICATION_VERSION,
    }


def _require_runtime() -> DurableRuntime:
    runtime = _runtime
    if runtime is None:
        raise DurableRuntimeNotLaunchedError
    return runtime


@DBOS.workflow()
def solve_durably(
    job_id: str,
    network: NetworkRef,
    params: Mapping[str, object],
    retries: RetryPolicy,
    storage_retries: RetryPolicy,
) -> None:
    """Do not record before publishing: the order is what makes ``finished_at`` mean
    the results are readable."""
    solved = _solve_until_it_answers(job_id, network, params, retries)
    published = _publish_until_it_stores(job_id, solved, storage_retries)
    _record_outcome(job_id, published)
    if published.is_storage_failure:
        raise PublishFailedError(job_id, published.outcome.detail or "")


def _solve_until_it_answers(
    job_id: str, network: NetworkRef, params: Mapping[str, object], retries: RetryPolicy
) -> SolveAttempt:
    attempt = 0
    while True:
        attempt += 1
        try:
            return _solve_once(SolveTask(job_id, network, params, attempt))
        except TransientSolveError as failure:
            _wait_or_record_exhausted(job_id, attempt, failure, retries)


def _publish_until_it_stores(job_id: str, solved: SolveAttempt, retries: RetryPolicy) -> Published:
    attempt = 0
    while True:
        attempt += 1
        published = _publish_attempt(job_id, solved)
        if not published.is_storage_failure or retries.is_final_attempt(attempt):
            return published
        DBOS.sleep(retries.calculate_backoff_seconds(attempt))


@DBOS.step()
def _solve_once(task: SolveTask) -> SolveAttempt:
    """One attempt, checkpointed so a replay reads its result instead of re-running it.

    Step-level retries stay off: that count is in-process, so it would not survive a
    restart and would multiply with the loop above.
    """
    return _require_runtime().work.solve(task)


@DBOS.step()
def _publish_attempt(job_id: str, solved: SolveAttempt) -> Published:
    return _require_runtime().work.publish(job_id, solved)


@DBOS.step()
def _record_outcome(job_id: str, published: Published) -> None:
    _require_runtime().work.record_outcome(job_id, published)


@DBOS.step()
def _record_retries_exhausted(job_id: str, detail: str) -> None:
    _require_runtime().work.record_outcome(
        job_id,
        Published(Outcome.build_failure(FailureReason.RETRIES_EXHAUSTED, detail=detail), None),
    )


def _wait_or_record_exhausted(
    job_id: str, attempt: int, failure: TransientSolveError, retries: RetryPolicy
) -> None:
    if retries.is_final_attempt(attempt):
        _record_retries_exhausted(job_id, failure.detail)
        raise failure
    DBOS.sleep(retries.calculate_backoff_seconds(attempt))
