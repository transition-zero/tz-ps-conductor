"""DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import concurrent.futures
import logging
import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import NoReturn, Protocol, override

from dbos import DBOS, DBOSConfig, Queue
from tz_ps_models import (
    FailureReason,
    ImportOutcome,
    Outcome,
    RecordResult,
    RunInput,
    RunTarget,
)
from tz_ps_ports import (
    ImportSteps,
    MeasuresSteps,
    MeasuresWritten,
    Published,
    ScheduledJobs,
    SolveAttempt,
    SolveSteps,
    SolveTask,
    TransientSolveError,
    UnknownScheduledJobError,
    set_log_context,
)

from tz_ps_durable_runner.config import DurableConfig, RetryPolicy
from tz_ps_durable_runner.errors import (
    DurableRuntimeNotLaunchedError,
    ImportStepsNotBoundError,
    MeasuresStepsNotBoundError,
    PublishFailedError,
    SystemDatabaseMismatchError,
)

logger = logging.getLogger(__name__)

APP_NAME = "tz-ps-composer"
QUEUE_NAME = "tz-ps-solve"
# Its own queue, so imports never wait behind a long solve for a worker slot.
IMPORT_QUEUE_NAME = "tz-ps-import"
# One worker: the backfill works out one run's measures at a time, beside the solves.
MEASURES_QUEUE_NAME = "tz-ps-measures"
SCHEDULED_JOB_QUEUE_NAME = "tz-ps-scheduled-job"
# A new queue goes here too, or a process without scheduled jobs never takes its work.
_QUEUES_OF_A_RUNTIME_WITHOUT_SCHEDULED_JOBS = [QUEUE_NAME, IMPORT_QUEUE_NAME, MEASURES_QUEUE_NAME]

# Bump when a step is added, removed, reordered or renamed in solve_durably, or when its
# parameters change: recovery replays by step position and deserializes the recorded
# arguments, and it matches a step by the name DBOS recorded.
# 6: dbos 3 stores workflow inputs and outputs in tables dbos 2 does not read, so a
# process on dbos 2 must not be offered a workflow a dbos 3 process wrote.
# 7: import_durably joins, which a process on 6 has not registered.
# 8: ImportOutcome, the recorded result of import_durably's import step, gains warnings.
# 9: NetworkFileWarning, held in ImportOutcome.warnings, gains value_left_out.
# 10: Outcome, held in SolveAttempt and Published, replaces is_success with status.
# 11: solve_durably takes the run's input and target in place of its network.
# 12: HandoverKeys, held in the solve request, gains run_values.
# 13: write_missing_measures_durably joins, which a process on 12 has not registered.
# 14: run_scheduled_job joins, which a process on 13 has not registered.
APPLICATION_VERSION = "14"

_SUFFIX_LENGTH = 8

# DBOS's default is 1.0. Its listener thread sleeps this long between polls, and
# DBOS.destroy() joins it, so every stop waits up to one interval.
_NOTIFICATION_POLL_SECONDS = 0.05

# The shortest time between two checks of the import queue for new work; DBOS's default is 1.0.
_IMPORT_QUEUE_POLL_SECONDS = 0.1

# The name dbos._logger.init_logger gives the handler.
_DBOS_CONSOLE_HANDLER_NAME = "__dbos_console_log_handler__"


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
    imports: ImportSteps | None = None
    """``None`` for a runtime that runs no imports; one recovered into it fails."""
    measures: MeasuresSteps | None = None
    """``None`` for a runtime that backfills no measures; a backfill recovered into it
    fails."""
    scheduled_jobs: ScheduledJobs | None = None
    """``None`` for a runtime that runs no scheduled job, which then takes none from their
    queue. Read at launch only: a later start that rebinds the runtime changes neither."""


_lock = threading.Lock()
# Module-level because ``@DBOS.workflow()`` must decorate a module-level function,
# which cannot close over an injected collaborator; ``None`` means "not launched".
_runtime: DurableRuntime | None = None


def start_durable_runtime(runtime: DurableRuntime) -> None:
    """Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's.
    """
    global _runtime
    with _lock:
        if _runtime is None:
            # Bound before launch: launch starts recovering interrupted workflows at
            # once, and a recovered step reads the runtime through _get_runtime.
            _runtime = runtime
            try:
                DBOS(config=_dbos_config(runtime.system_database_url))
                if runtime.scheduled_jobs is None:
                    DBOS.listen_queues(_QUEUES_OF_A_RUNTIME_WITHOUT_SCHEDULED_JOBS)
                DBOS.launch()
                _remove_the_dbos_console_handler()
                # register_queue refuses to run on a thread with a running event loop.
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                    pool.submit(_register_queues, runtime.config).result()
                    pool.submit(_save_schedules, runtime.scheduled_jobs).result()
            except BaseException:
                _runtime = None
                DBOS.destroy()
                raise
            return
        if runtime.system_database_url != _runtime.system_database_url:
            # DBOS would go on checkpointing to the first database while its caller
            # reads job records from the second.
            raise SystemDatabaseMismatchError(
                _runtime.system_database_url, runtime.system_database_url
            )
        _runtime = runtime


def _remove_the_dbos_console_handler() -> None:
    """DBOS gives its logger a console handler in its own format, and stops it propagating,
    whenever the logger has no handler; whoever configures logging decides where it goes."""
    dbos_logger = logging.getLogger("dbos")
    for handler in list(dbos_logger.handlers):
        if handler.name == _DBOS_CONSOLE_HANDLER_NAME:
            dbos_logger.removeHandler(handler)
            dbos_logger.propagate = True


_LOGGED_MARK = "_tz_ps_durable_runner_logged"


def _raise_logged(error: Exception, message: str, *args: object) -> NoReturn:
    """A workflow raises its failure through this, or DBOS logs it a second time."""
    logger.error(message, *args)
    setattr(error, _LOGGED_MARK, True)
    raise error


class _DropDbosCopyOfALoggedError(logging.Filter):
    @override
    def filter(self, record: logging.LogRecord) -> bool:
        error = record.exc_info[1] if record.exc_info else None
        return not getattr(error, _LOGGED_MARK, False)


logging.getLogger("dbos").addFilter(_DropDbosCopyOfALoggedError())


def stop_durable_runtime() -> None:
    global _runtime
    with _lock:
        if _runtime is None:
            return
        # Plain destroy: destroy_registry=True would drop solve_durably's registration,
        # leaving a later start_durable_runtime() with nothing to recover interrupted work into.
        DBOS.destroy()
        _runtime = None


def _register_queues(config: DurableConfig) -> None:
    DBOS.register_queue(QUEUE_NAME, worker_concurrency=config.worker_concurrency)
    DBOS.register_queue(
        IMPORT_QUEUE_NAME,
        worker_concurrency=config.import_concurrency,
        polling_interval_sec=_IMPORT_QUEUE_POLL_SECONDS,
    )
    DBOS.register_queue(MEASURES_QUEUE_NAME, worker_concurrency=1)
    # One run at a time across every process, so a long run never overlaps the next.
    DBOS.register_queue(SCHEDULED_JOB_QUEUE_NAME, global_concurrency=1)


def _save_schedules(scheduled_jobs: ScheduledJobs | None) -> None:
    if scheduled_jobs is None:
        return
    DBOS.apply_schedules(
        [
            {
                "schedule_name": job.name,
                "workflow_fn": run_scheduled_job,
                "schedule": job.cron,
                "context": job.name,
                "queue_name": SCHEDULED_JOB_QUEUE_NAME,
            }
            for job in scheduled_jobs.list_scheduled_jobs()
        ]
    )


def find_solve_queue() -> Queue | None:
    if _runtime is None:
        return None
    return DBOS.retrieve_queue(QUEUE_NAME)


def build_workflow_id(job_id: str) -> str:
    """Deliberately *not* the job id, only prefixed with it so logs stay greppable.

    Reusing the job id would make a re-dispatch a no-op, since DBOS treats an assigned
    id as an idempotency key.
    """
    return f"{job_id}:{uuid.uuid4().hex[:_SUFFIX_LENGTH]}"


def _dbos_config(system_database_url: str) -> DBOSConfig:
    return {
        "name": APP_NAME,
        "system_database_url": system_database_url,
        "application_version": APPLICATION_VERSION,
        "notification_listener_polling_interval_sec": _NOTIFICATION_POLL_SECONDS,
    }


def _get_runtime() -> DurableRuntime:
    runtime = _runtime
    if runtime is None:
        raise DurableRuntimeNotLaunchedError
    return runtime


def _get_measures_steps() -> MeasuresSteps:
    measures = _get_runtime().measures
    if measures is None:
        raise MeasuresStepsNotBoundError
    return measures


def _get_import_steps() -> ImportSteps:
    imports = _get_runtime().imports
    if imports is None:
        raise ImportStepsNotBoundError
    return imports


@DBOS.workflow()
def solve_durably(
    job_id: str,
    input: RunInput,
    target: RunTarget,
    params: Mapping[str, object],
    retries: RetryPolicy,
    storage_retries: RetryPolicy,
) -> None:
    """Do not record before publishing: the order is what makes ``finished_at`` mean
    the results are readable."""
    with set_log_context(job=job_id):
        solved = _solve_until_it_answers(SolveTask(job_id, input, target, params, 1), retries)
        published = _publish_until_it_stores(job_id, solved, storage_retries)
        _record_outcome(job_id, published)
        if published.is_storage_failure:
            detail = published.outcome.detail or ""
            _raise_logged(
                PublishFailedError(job_id, detail),
                "job %r could not store its results: %s",
                job_id,
                detail,
            )


def _solve_until_it_answers(first: SolveTask, retries: RetryPolicy) -> SolveAttempt:
    task = first
    while True:
        try:
            return _solve_once(task)
        except TransientSolveError as failure:
            _wait_or_record_exhausted(task.job_id, task.attempt, failure, retries)
        task = task._replace(attempt=task.attempt + 1)


def _publish_until_it_stores(job_id: str, solved: SolveAttempt, retries: RetryPolicy) -> Published:
    attempt = 0
    while True:
        attempt += 1
        published = _publish_attempt(job_id, solved)
        if not published.is_storage_failure or retries.is_final_attempt(attempt):
            return published
        backoff = retries.calculate_backoff_seconds(attempt)
        logger.warning(
            "job %r could not store its results on publish attempt %d, retrying in %g seconds",
            job_id,
            attempt,
            backoff,
        )
        DBOS.sleep(backoff)


@DBOS.step()
def _solve_once(task: SolveTask) -> SolveAttempt:
    """One attempt, checkpointed so a replay reads its result instead of re-running it.

    Step-level retries stay off: that count is in-process, so it would not survive a
    restart and would multiply with the loop above.
    """
    return _get_runtime().work.solve(task)


@DBOS.step()
def _publish_attempt(job_id: str, solved: SolveAttempt) -> Published:
    return _get_runtime().work.publish(job_id, solved)


@DBOS.step()
def _record_outcome(job_id: str, published: Published) -> None:
    _get_runtime().work.record_outcome(job_id, published)


@DBOS.step()
def _record_retries_exhausted(job_id: str, detail: str) -> None:
    _get_runtime().work.record_outcome(
        job_id,
        Published(Outcome.build_failure(FailureReason.RETRIES_EXHAUSTED, detail=detail), None),
    )


def _wait_or_record_exhausted(
    job_id: str, attempt: int, failure: TransientSolveError, retries: RetryPolicy
) -> None:
    if retries.is_final_attempt(attempt):
        _record_retries_exhausted(job_id, failure.detail)
        _raise_logged(
            failure,
            "job %r failed transiently on all %d attempts: %s",
            job_id,
            attempt,
            failure.detail,
        )
    backoff = retries.calculate_backoff_seconds(attempt)
    logger.warning(
        "job %r attempt %d failed transiently, retrying in %g seconds: %s",
        job_id,
        attempt,
        backoff,
        failure.detail,
    )
    DBOS.sleep(backoff)


@DBOS.workflow()
def import_durably(import_id: str) -> None:
    """Takes the id alone: a replay reads the request and the staged file again."""
    _mark_import_running(import_id)
    outcome = _import_staged_file(import_id)
    _record_import_outcome(import_id, outcome)


@DBOS.step()
def _mark_import_running(import_id: str) -> None:
    _get_import_steps().mark_running(import_id)


@DBOS.step()
def _import_staged_file(import_id: str) -> ImportOutcome:
    return _get_import_steps().import_staged_file(import_id)


@DBOS.step()
def _record_import_outcome(import_id: str, outcome: ImportOutcome) -> None:
    _get_import_steps().record_outcome(import_id, outcome)


@DBOS.workflow()
def write_missing_measures_durably() -> list[MeasuresWritten]:
    """Lists the runs once, then a step per run, so a replay after a restart reads each
    finished run's result and works out only the runs still to do."""
    return [_write_missing_measures(run_id) for run_id in _list_runs_missing_measures()]


@DBOS.step()
def _list_runs_missing_measures() -> list[str]:
    return _get_measures_steps().list_runs_missing_measures()


@DBOS.step()
def _write_missing_measures(run_id: str) -> MeasuresWritten:
    return _get_measures_steps().write_missing_measures(run_id)


@DBOS.workflow()
def run_scheduled_job(scheduled_at: datetime, job_name: str) -> None:
    """DBOS passes the time the schedule fired first and the schedule's context second."""
    while _run_part_of_scheduled_job(job_name):
        pass


@DBOS.step()
def _run_part_of_scheduled_job(job_name: str) -> bool:
    try:
        return _get_scheduled_jobs(job_name).run_scheduled_job(job_name)
    except UnknownScheduledJobError:
        # A schedule stays in the system database after its job is gone.
        logger.warning("no scheduled job is named %r, so its run does nothing", job_name)
        return False


def _get_scheduled_jobs(job_name: str) -> ScheduledJobs:
    scheduled_jobs = _get_runtime().scheduled_jobs
    if scheduled_jobs is None:
        raise UnknownScheduledJobError(job_name)
    return scheduled_jobs
