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

# Bump when a step is added, removed or reordered in run_solve, or when its parameters
# change: recovery replays by step position and deserializes the recorded arguments.
APPLICATION_VERSION = "3"

PUBLISH_STEP = "_publish"
"""The step a re-publish forks from, found by name rather than by position."""

_SUFFIX_LENGTH = 8


class JobCompletion(Protocol):
    """The runner's inbound completion seam, satisfied structurally by ``Runner``.

    An implementer must apply the outcome *and* release whatever is waiting on it.
    """

    def update_job_status(self, job_id: str, outcome: Outcome) -> RecordResult: ...


@dataclass(frozen=True)
class DurableRuntime:
    system_database_url: str
    work: SolveSteps
    completion: JobCompletion
    config: DurableConfig


_lock = threading.Lock()
# Module-level because ``@DBOS.workflow()`` must decorate a module-level function,
# which cannot close over an injected collaborator; ``None`` means "not launched".
_runtime: DurableRuntime | None = None
_queue: Queue | None = None


def launch(runtime: DurableRuntime) -> None:
    """Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _runtime
    with _lock:
        if _runtime is None:
            _declare_queue(runtime.config.worker_concurrency)
            DBOS(config=_dbos_config(runtime.system_database_url))
            DBOS.launch()
        elif runtime.system_database_url != _runtime.system_database_url:
            # DBOS would go on checkpointing to the first database while its caller
            # reads job records from the second.
            raise SystemDatabaseMismatchError(
                _runtime.system_database_url, runtime.system_database_url
            )
        _runtime = runtime


def shutdown() -> None:
    global _runtime
    with _lock:
        if _runtime is None:
            return
        # Plain destroy: destroy_registry=True would drop run_solve's registration,
        # leaving a later launch() with nothing to recover interrupted work into.
        # ``_queue`` is kept for the same reason.
        DBOS.destroy()
        _runtime = None


def solve_queue() -> Queue | None:
    return _queue


def workflow_id_for(job_id: str) -> str:
    """Deliberately *not* the job id, only prefixed with it so logs stay greppable.

    Reusing the job id would make a re-dispatch a no-op, since DBOS treats an assigned
    id as an idempotency key.
    """
    return f"{job_id}:{uuid.uuid4().hex[:_SUFFIX_LENGTH]}"


def _declare_queue(worker_concurrency: int) -> None:
    """The concurrency comes from config, so the queue cannot be built at import.
    An in-memory queue refuses a later change and rejects a duplicate name, so the
    first launch in a process fixes it.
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
def run_solve(
    job_id: str,
    network: NetworkRef,
    params: Mapping[str, object],
    retries: RetryPolicy,
    storage_retries: RetryPolicy,
) -> None:
    """Solve, publish, record — each one checkpointed, in that order.

    Publishing before recording is what makes ``finished_at`` mean the results are
    readable. A storage failure records its outcome and then raises, so the ERROR list
    holds the runs another attempt can still help.
    """
    solved = _solve_until_it_answers(job_id, network, params, retries)
    published = _publish_until_it_stores(job_id, solved, storage_retries)
    _record(job_id, published)
    if published.is_storage_failure:
        raise PublishFailedError(job_id, published.outcome.detail or "")


def _solve_until_it_answers(
    job_id: str, network: NetworkRef, params: Mapping[str, object], retries: RetryPolicy
) -> SolveAttempt:
    attempt = 0
    while True:
        attempt += 1
        try:
            return _attempt_solve(SolveTask(job_id, network, params, attempt))
        except TransientSolveError as failure:
            _after_transient_failure(job_id, attempt, failure, retries)


def _publish_until_it_stores(job_id: str, solved: SolveAttempt, retries: RetryPolicy) -> Published:
    attempt = 0
    while True:
        attempt += 1
        published = _publish(job_id, solved)
        if not published.is_storage_failure or retries.is_final_attempt(attempt):
            return published
        DBOS.sleep(retries.backoff_for(attempt))


@DBOS.step()
def _attempt_solve(task: SolveTask) -> SolveAttempt:
    """One attempt, checkpointed so a replay reads its result instead of re-running it.

    Step-level retries stay off: that count is in-process, so it would not survive a
    restart and would multiply with the loop above. Exhausted step retries would also
    raise DBOSMaxStepRetriesExceeded rather than the failure the body catches.
    """
    return _require_runtime().work.compute(task)


@DBOS.step()
def _publish(job_id: str, solved: SolveAttempt) -> Published:
    return _require_runtime().work.publish(job_id, solved)


@DBOS.step()
def _record(job_id: str, published: Published) -> None:
    _require_runtime().work.record(job_id, published)


@DBOS.step()
def _record_exhausted(job_id: str, detail: str) -> None:
    _require_runtime().completion.update_job_status(
        job_id, Outcome.failure(FailureReason.RETRIES_EXHAUSTED, detail=detail)
    )


def _after_transient_failure(
    job_id: str, attempt: int, failure: TransientSolveError, retries: RetryPolicy
) -> None:
    if retries.is_final_attempt(attempt):
        _record_exhausted(job_id, failure.detail)
        raise failure
    DBOS.sleep(retries.backoff_for(attempt))
