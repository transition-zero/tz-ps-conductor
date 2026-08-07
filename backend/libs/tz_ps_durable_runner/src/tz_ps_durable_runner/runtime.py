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
from tz_ps_models import FailureReason, JobId, NetworkModel, Outcome, RecordResult
from tz_ps_ports import TransientSolveError

from tz_ps_durable_runner.config import DurableConfig
from tz_ps_durable_runner.errors import DurableRuntimeNotLaunchedError, SystemDatabaseMismatchError

APP_NAME = "tz-ps-composer"
QUEUE_NAME = "tz-ps-solve"

# Bump when a step is added, removed or reordered in run_solve: recovery replays a
# workflow by step position, so a shifted step would read another step's result.
APPLICATION_VERSION = "1"

_SUFFIX_LENGTH = 8


class SolveWork(Protocol):
    """What the workflow body calls, satisfied structurally by ``LocalSolveWorker``."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None: ...


class JobCompletion(Protocol):
    """The runner's inbound completion seam, satisfied structurally by ``Runner``.

    An implementer must apply the outcome *and* release whatever is waiting on it.
    """

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult: ...


@dataclass(frozen=True)
class DurableRuntime:
    system_database_url: str
    work: SolveWork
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


def workflow_id_for(job_id: JobId) -> str:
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
def run_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    config = _require_runtime().config
    for attempt in range(config.max_attempts):
        try:
            _attempt_solve(job_id, model, params)
            return
        except TransientSolveError as failure:
            _after_transient_failure(job_id, attempt, failure, config)


@DBOS.step()
def _attempt_solve(job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
    """One attempt, checkpointed so a replay reads its result instead of re-running it.

    Step-level retries stay off: that count is in-process, so it would not survive a
    restart and would multiply with the loop above.
    """
    _require_runtime().work.run(job_id, model, params)


@DBOS.step()
def _record_exhausted(job_id: JobId, detail: str) -> None:
    _require_runtime().completion.update_job_status(
        job_id, Outcome.failure(FailureReason.RETRIES_EXHAUSTED, detail=detail)
    )


def _after_transient_failure(
    job_id: JobId, attempt: int, failure: TransientSolveError, config: DurableConfig
) -> None:
    if attempt + 1 >= config.max_attempts:
        _record_exhausted(job_id, failure.detail)
        raise failure
    DBOS.sleep(_backoff_seconds(attempt, config))


def _backoff_seconds(attempt: int, config: DurableConfig) -> float:
    return config.backoff_seconds * (config.backoff_rate**attempt)
