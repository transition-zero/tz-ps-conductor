"""DBOS may be constructed only once per process and must be launched after every
workflow is registered, which makes it a process-wide resource rather than
something the composition root can hold an instance of.
"""

from __future__ import annotations

import concurrent.futures
import logging
import threading
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Final, NoReturn, Protocol, override

from dbos import DBOS, DBOSConfig, Queue, ScheduleInput, WorkflowStatusString
from tz_ps_datawarehouse import ExecutorHeartbeatStore, WorkflowRunStore
from tz_ps_models import (
    ExportOutcome,
    ExportStatus,
    FailureReason,
    ImportFailureReason,
    ImportOutcome,
    ImportStatus,
    Outcome,
    RecordResult,
    RunInput,
    RunTarget,
)
from tz_ps_ports import (
    MAX_PARTS_PER_FIRING,
    ExportSteps,
    ImportSteps,
    JobSize,
    Published,
    ScheduledJob,
    ScheduledJobs,
    SolveAttempt,
    SolveSteps,
    SolveTask,
    TransientSolveError,
    UnknownScheduledJobError,
    WorkflowRuns,
    set_log_context,
)

from tz_ps_durable_runner.config import DurableConfig, RetryPolicy
from tz_ps_durable_runner.errors import (
    DurableRuntimeNotLaunchedError,
    ExportStepsNotBoundError,
    ImportStepsNotBoundError,
    PublishFailedError,
    SystemDatabaseMismatchError,
    WorkflowRunsNotBoundError,
)
from tz_ps_durable_runner.root_workflows import submit_root_workflow
from tz_ps_durable_runner.step_recorder import DbosStepRecorder
from tz_ps_durable_runner.takeover import OutputSweep, TakeOver, TakeOverLoop

logger = logging.getLogger(__name__)

APP_NAME = "tz-ps-conductor"
QUEUE_NAME = "tz-ps-solve"
# Its own queue, so imports never wait behind a long solve for a worker slot.
IMPORT_QUEUE_NAME = "tz-ps-import"
# Each process takes workflow runs from a run queue of its own, so a run reaches only the
# process that started it or a process that took it over with its step packages.
_RUN_QUEUE_PREFIX = "tz-ps-workflow-run"
SCHEDULED_JOB_QUEUE_NAME = "tz-ps-scheduled-job"
# On the scheduled jobs' queue, which runs one part at a time across every process, so the
# one solve-sized process the memory limits leave beside the solves is never two.
EXPORT_QUEUE_NAME = SCHEDULED_JOB_QUEUE_NAME
# The queue for a job that does its work on a thread of this process, so such a job never
# waits behind a solve-sized job for the one solve-sized slot.
IN_PROCESS_JOB_QUEUE_NAME = "tz-ps-in-process-job"
# Each part is a workflow of its own, so the queue frees between parts. A job that paces
# itself reads the same count from tz_ps_ports.
MAX_PARTS_PER_SCHEDULED_RUN = MAX_PARTS_PER_FIRING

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
# 14: Outcome, held in SolveAttempt and Published, gains warnings.
# 15: solve_durably's params name HiGHS's algorithm `algorithm`, which was `method`.
# 16: run_scheduled_job joins, which a process on 15 has not registered.
# 17: ImportOutcome, the recorded result of import_durably's import step, gains dropped_warnings.
# 18: PyPSA provides optimal_energy_capacity and installed_energy_capacity.
# 19: PyPSA provides congestion_rent.
# 20: PyPSA provides start_up_opex and shut_down_opex.
# 21: import_durably reads the file and saves the network in two steps, marking each phase, and
# records a failure when one of them raises.
# 22: export_durably joins, which a process on 21 has not registered.
# 23: export_durably's mark-running step answers the export's status, and its write step
#     answers None for a cancel, where a process on 22 recorded neither.
# 24: APP_NAME becomes tz-ps-conductor. DBOS keeps a version name for one application, and
#     a process on 23 registers its queues under another name.
# 25: ImportOutcome, the recorded result of import_durably's steps, gains problems.
# 26: ExportOutcome, the recorded result of export_durably's steps, gains problems.
# 27: write_missing_figures_durably joins, which a process on 26 has not registered.
# 28: run_workflow_durably records the output of each pass and each loop, as a step
#     of its own.
# 29: write_missing_measures_durably walks networks rather than runs, so its steps take and
#     answer other types.
# 30: write_missing_measures_durably and write_missing_figures_durably go, so a process on
#     30 is never offered one of them that a process on 29 left behind.
# 31: run_next_part_of_scheduled_job joins, which a process on 30 has not registered.
# 32: run_scheduled_job records a step before its first part, which a process on 31 matches to
#     another step. The job re-finds its own work, so a stranded firing costs nothing.
# 33: HandoverKeys, held in the solve request, gains run_values_by_label.
APPLICATION_VERSION = "33"

_SUFFIX_LENGTH = 8

_IMPORT_OUTCOME_ATTEMPTS: Final = 4

_RUN_WORKFLOW_PREFIX: Final = "workflow-run:"

SCHEDULED_PART_PREFIX: Final = "scheduled-job-part:"

SCHEDULE_PREFIX: Final = "sched-"

_TRIGGER_MARK: Final = "trigger-"

_FIRST_PART: Final = 1

# How long the stop waits for a step that it cannot end, such as one that runs in a thread.
# A step that ends inside this limit lets the stop remove the beat, so the next process
# continues the run at once. A longer step costs this stop the limit, and the next process
# the take-over limit.
_RUN_STOP_SECONDS: Final = 2.0

_STEP_RAISED: Final = ImportOutcome.build_failure(
    ImportFailureReason.UNKNOWN, "the import failed unexpectedly; the server log holds the cause"
)

# DBOS's default is 1.0. Its listener thread sleeps this long between polls, and
# DBOS.destroy() joins it, so every stop waits up to one interval.
_NOTIFICATION_POLL_SECONDS = 0.05

# The shortest time between two checks of the import queue for new work; DBOS's default is 1.0.
_IMPORT_QUEUE_POLL_SECONDS = 0.1

_SECONDS_A_DAY = 24 * 60 * 60.0

# The name dbos._logger.init_logger gives the handler.
_DBOS_CONSOLE_HANDLER_NAME = "__dbos_console_log_handler__"


class JobCompletion(Protocol):
    """The runner's inbound completion seam, satisfied structurally by ``Runner``.

    An implementer must apply the outcome *and* release whatever is waiting on it.
    """

    def record_outcome(self, job_id: str, outcome: Outcome) -> RecordResult: ...


class ExecutorMark(Protocol):
    """Where the process that owns a storage root names its executor for the owner after it.

    An implementer must answer an id only when the process that wrote it has ended, and
    ended without its own stop: a start discards the beat of that executor, and another
    process then takes over work that would still run there."""

    def find_unstopped_executor_id(self) -> str | None: ...

    def write_executor_id(self, executor_id: str) -> None: ...


@dataclass(frozen=True)
class DurableRuntime:
    system_database_url: str
    work: SolveSteps
    config: DurableConfig
    heartbeats: ExecutorHeartbeatStore
    workflow_run_store: WorkflowRunStore
    imports: ImportSteps | None = None
    """``None`` for a runtime that runs no imports; one recovered into it fails."""
    workflow_runs: WorkflowRuns | None = None
    """``None`` for a runtime that runs no workflow runs; one recovered into it fails."""
    exports: ExportSteps | None = None
    """``None`` for a runtime that runs no exports; one recovered into it fails."""
    scheduled_jobs: tuple[ScheduledJobs, ...] = ()
    """The providers whose jobs run on a schedule. An empty tuple means a runtime that runs
    no scheduled job, which then takes none from their queue. Read at launch only: a later
    start that rebinds the runtime changes neither."""
    submits_the_jobs_due_at_start: bool = True
    """False saves each schedule and submits none of its firings, so a caller that waits on
    one firing submits its own and gets the work rather than a firing that found it done."""
    executor_mark: ExecutorMark | None = None
    """``None`` for a process that owns no storage root, such as a notebook. The work of a
    process that ended without its stop then waits the take-over limit."""
    stop_the_solves: Callable[[], None] | None = None
    """Called by the stop once no take-over can start, and before it decides whether the
    beat goes. It must end each solve this process runs and refuse every later one, because
    a solve that still runs keeps the beat. ``None`` leaves each solve to keep it."""


_lock = threading.Lock()
# Module-level because ``@DBOS.workflow()`` must decorate a module-level function,
# which cannot close over an injected collaborator; ``None`` means "not launched".
_runtime: DurableRuntime | None = None
_take_over_loop: TakeOverLoop | None = None
# Held because DBOS.destroy() drops the instance, and the stop asks it what still runs here.
_dbos: DBOS | None = None

# The queue of each job this process holds, by name, because a part after the first reaches
# the runner with the name alone.
_queue_of_job: dict[str, str] = {}

_ENDED_STATUSES: Final = frozenset(
    {WorkflowStatusString.SUCCESS.value, WorkflowStatusString.ERROR.value}
)

_WAITING_STATUSES: Final = frozenset(
    {WorkflowStatusString.ENQUEUED.value, WorkflowStatusString.DELAYED.value}
)


def start_durable_runtime(runtime: DurableRuntime) -> None:
    """Rebinding on every call matters: rebuilding the composition root builds a fresh
    worker, and the workflow must reach that one, not the previous wiring's. Each launch
    makes a new random executor id."""
    global _runtime
    with _lock:
        if _runtime is None:
            # Bound before launch: launch starts recovering interrupted workflows at
            # once, and a recovered step reads the runtime through _get_runtime.
            _runtime = runtime
            try:
                _start_dbos(runtime, uuid.uuid4().hex)
            except BaseException:
                _runtime = None
                _stop_take_over()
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


def _start_dbos(runtime: DurableRuntime, executor_id: str) -> None:
    global _dbos, _take_over_loop
    # The first beat comes before any run this process owns, or another process could
    # read the run's owner as stopped.
    runtime.heartbeats.record_beat(executor_id, time.time())
    _write_the_executor_to_the_mark(runtime, executor_id)
    # Before the launch, because the launch recovers interrupted workflows at once, and a
    # stop in this process refuses every run until this call.
    _start_the_workflow_runs(runtime)
    _dbos = DBOS(config=_dbos_config(runtime.system_database_url, executor_id))
    DBOS.listen_queues(_list_listened_queues(runtime, executor_id))
    DBOS.launch()
    _remove_the_dbos_console_handler()
    # register_queue refuses to run on a thread with a running event loop.
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(_register_queues, runtime.config, executor_id).result()
        pool.submit(
            _save_schedules, runtime.scheduled_jobs, runtime.submits_the_jobs_due_at_start
        ).result()
    _take_over_loop = TakeOverLoop(
        _build_take_over, runtime.config.heartbeat_seconds, _build_output_sweep(runtime.config)
    )
    _take_over_loop.start()


def _write_the_executor_to_the_mark(runtime: DurableRuntime, executor_id: str) -> None:
    """A failure here costs the take-over limit and no more, as a failure to discard a beat
    at the stop does."""
    mark = runtime.executor_mark
    if mark is None:
        return
    try:
        unstopped = mark.find_unstopped_executor_id()
        if unstopped is not None:
            logger.warning(
                "executor %r ended without its stop, so its beat goes and this process "
                "takes its work over at once",
                unstopped,
            )
            _discard_the_beat(runtime, unstopped)
        mark.write_executor_id(executor_id)
    except Exception:
        logger.exception("could not write executor %r to the mark", executor_id)


def _list_listened_queues(runtime: DurableRuntime, executor_id: str) -> list[str]:
    # A new queue goes here too, or no process takes its work.
    queues = [QUEUE_NAME, IMPORT_QUEUE_NAME, build_run_queue_name(executor_id)]
    if runtime.scheduled_jobs or runtime.exports is not None:
        queues.append(SCHEDULED_JOB_QUEUE_NAME)
    if runtime.scheduled_jobs:
        queues.append(IN_PROCESS_JOB_QUEUE_NAME)
    return queues


def stop_durable_runtime() -> None:
    global _dbos, _runtime
    with _lock:
        if _runtime is None:
            return
        _stop_take_over()
        if _runtime.stop_the_solves is not None:
            _runtime.stop_the_solves()
        _stop_the_work_of_this_process(_runtime, _dbos)
        _dbos = None
        _runtime = None


def _stop_the_work_of_this_process(runtime: DurableRuntime, dbos: DBOS | None) -> None:
    """The beat goes only when no work of this process outlives the stop. Another process
    takes over every workflow of an executor whose beat has gone, so work that still runs
    here would run a second time there."""
    executor_id = DBOS.executor_id
    _stop_the_workflow_runs(runtime, executor_id)
    # Plain destroy: destroy_registry=True would drop solve_durably's registration,
    # leaving a later start_durable_runtime() with nothing to recover interrupted work into.
    DBOS.destroy()
    # Again, because the destroy is what ends the dispatch: the run queue could start a run
    # between the first stop and the destroy. The later answer replaces the earlier one: a
    # run of the first answer that ended during the destroy holds no work now.
    running = _stop_the_workflow_runs(runtime, executor_id)
    if not running and not _list_the_work_the_run_stop_left(runtime, dbos, executor_id):
        _discard_the_beat(runtime, executor_id)


def _list_the_work_the_run_stop_left(
    runtime: DurableRuntime, dbos: DBOS | None, executor_id: str
) -> list[str]:
    """Each workflow that still runs in this process and that the stop of the runs did not
    answer for, such as a solve, an import or an export. The stop of the runs does not end
    one, and a solve runs a child process that outlives the destroy."""
    if dbos is None:
        return []
    # _active_workflows_set is private in DBOS 3.2.0; the test of the beat that other work
    # keeps, in tests/test_runtime.py, holds an upgrade that renames it.
    running = [
        workflow_id
        for workflow_id in dbos._active_workflows_set.activeList()
        if not _is_a_run_the_engine_stopped(runtime, workflow_id)
    ]
    if running:
        logger.warning(
            "this process still runs the workflows %s, so the beat of executor %r stays and "
            "the next process waits the take-over limit",
            running,
            executor_id,
        )
    return running


def _is_a_run_the_engine_stopped(runtime: DurableRuntime, workflow_id: str) -> bool:
    """A runtime that binds no engine answers for no workflow run: a rebind of the runtime
    leaves the run of an earlier engine running here, and the stop asks that engine
    nothing."""
    return runtime.workflow_runs is not None and workflow_id.startswith(_RUN_WORKFLOW_PREFIX)


def _start_the_workflow_runs(runtime: DurableRuntime) -> None:
    workflow_runs = runtime.workflow_runs
    if workflow_runs is not None:
        workflow_runs.start_runs()


def _stop_the_workflow_runs(runtime: DurableRuntime, executor_id: str) -> list[str]:
    """Answers the runs whose work this process could not stop. The beat must stay for those:
    a process that took one over would run the step that still runs here."""
    workflow_runs = runtime.workflow_runs
    if workflow_runs is None:
        return []
    running = workflow_runs.stop_runs(_RUN_STOP_SECONDS)
    for run_id in running:
        logger.warning(
            "workflow run %s holds a step that the stop cannot end, so the beat of executor "
            "%r stays and the next process waits the take-over limit",
            run_id,
            executor_id,
        )
    return running


def _discard_the_beat(runtime: DurableRuntime, executor_id: str) -> None:
    """Runs after ``_stop_take_over``, or a cycle writes the beat again. That stop waits ten
    seconds for a cycle, so a slower cycle can still write the beat. That beat, like a failure
    here, costs the next process the take-over limit and no more."""
    try:
        runtime.heartbeats.discard_beat(executor_id)
    except Exception:
        logger.exception("could not discard the beat of executor %r", executor_id)


def _stop_take_over() -> None:
    global _take_over_loop
    if _take_over_loop is not None:
        _take_over_loop.stop()
    _take_over_loop = None


def _build_output_sweep(config: DurableConfig) -> OutputSweep:
    return OutputSweep(
        interval_seconds=config.output_sweep_seconds,
        step_output_seconds=config.step_output_days * _SECONDS_A_DAY,
    )


def _build_take_over(stranded_run_ids: set[str], output_sweep: OutputSweep) -> TakeOver:
    runtime = _get_runtime()
    return TakeOver(
        executor_id=DBOS.executor_id,
        heartbeats=runtime.heartbeats,
        workflow_run_store=runtime.workflow_run_store,
        workflow_runs=runtime.workflow_runs,
        takeover_seconds=runtime.config.takeover_seconds,
        submit_taken_over_run=submit_taken_over_run,
        holds_run_workflow=holds_run_workflow,
        stranded_run_ids=stranded_run_ids,
        output_sweep=output_sweep,
    )


def _register_queues(config: DurableConfig, executor_id: str) -> None:
    DBOS.register_queue(QUEUE_NAME, worker_concurrency=config.worker_concurrency)
    DBOS.register_queue(
        IMPORT_QUEUE_NAME,
        worker_concurrency=config.import_concurrency,
        polling_interval_sec=_IMPORT_QUEUE_POLL_SECONDS,
    )
    DBOS.register_queue(
        build_run_queue_name(executor_id), worker_concurrency=config.worker_concurrency
    )
    # One run at a time across every process, so a long run never overlaps the next.
    DBOS.register_queue(SCHEDULED_JOB_QUEUE_NAME, global_concurrency=1)
    DBOS.register_queue(IN_PROCESS_JOB_QUEUE_NAME, global_concurrency=1)


def _save_schedules(providers: tuple[ScheduledJobs, ...], submits_due_at_start: bool) -> None:
    global _queue_of_job
    jobs = [job for provider in providers for job in provider.list_scheduled_jobs()]
    _queue_of_job = {job.name: _build_queue_name_of(job.size) for job in jobs}
    if not providers:
        return
    DBOS.apply_schedules([_build_schedule_of(job) for job in jobs])
    if submits_due_at_start:
        _submit_the_jobs_due_at_start(jobs)


def _build_schedule_of(job: ScheduledJob) -> ScheduleInput:
    return {
        "schedule_name": job.name,
        "workflow_fn": run_scheduled_job,
        "schedule": job.cron,
        "context": job.name,
        "queue_name": _build_queue_name_of(job.size),
    }


def _build_queue_name_of(size: JobSize) -> str:
    if size is JobSize.IN_PROCESS:
        return IN_PROCESS_JOB_QUEUE_NAME
    return SCHEDULED_JOB_QUEUE_NAME


def _submit_the_jobs_due_at_start(jobs: list[ScheduledJob]) -> None:
    """After apply_schedules, because trigger_schedule raises for a schedule the system
    database does not hold yet."""
    for job in jobs:
        if job.is_due_at_start:
            DBOS.trigger_schedule(job.name)


def build_run_queue_name(executor_id: str) -> str:
    return f"{_RUN_QUEUE_PREFIX}:{executor_id}"


def submit_workflow_run(run_id: str) -> None:
    """On this process's own run queue, so no other process runs it while this one lives."""
    submit_root_workflow(
        build_run_workflow_id(run_id),
        build_run_queue_name(DBOS.executor_id),
        run_workflow_durably,
        run_id,
    )


def submit_taken_over_run(run_id: str) -> bool:
    """Moves the run's workflow to this process's run queue, or submits it when no workflow
    was enqueued before its process stopped. Answers False for a workflow that ended, which
    ``DBOS.resume_workflow`` would leave as it is. The caller holds the run's take-over."""
    workflow_id = build_run_workflow_id(run_id)
    own_queue = build_run_queue_name(DBOS.executor_id)
    status = DBOS.get_workflow_status(workflow_id)
    if status is None:
        submit_workflow_run(run_id)
        # DBOS keeps an existing workflow on its queue, so an enqueue that landed after the
        # read above leaves the run on the stopped process's queue unless it is moved.
        status = DBOS.get_workflow_status(workflow_id)
        if status is None or status.queue_name == own_queue:
            return True
    if status.status in _ENDED_STATUSES:
        return False
    DBOS.resume_workflow(workflow_id, queue_name=own_queue)
    return True


def holds_run_workflow(run_id: str) -> bool:
    status = DBOS.get_workflow_status(build_run_workflow_id(run_id))
    if status is None or status.status in _ENDED_STATUSES:
        return False
    if status.status in _WAITING_STATUSES:
        return status.queue_name == build_run_queue_name(DBOS.executor_id)
    return True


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


def build_run_workflow_id(run_id: str) -> str:
    """The run id itself, prefixed: a run has one workflow, so a second submission of it
    starts nothing."""
    return f"{_RUN_WORKFLOW_PREFIX}{run_id}"


def _dbos_config(system_database_url: str, executor_id: str) -> DBOSConfig:
    return {
        "name": APP_NAME,
        "executor_id": executor_id,
        "system_database_url": system_database_url,
        "application_version": APPLICATION_VERSION,
        "notification_listener_polling_interval_sec": _NOTIFICATION_POLL_SECONDS,
    }


def _get_runtime() -> DurableRuntime:
    runtime = _runtime
    if runtime is None:
        raise DurableRuntimeNotLaunchedError
    return runtime


def _get_workflow_runs() -> WorkflowRuns:
    workflow_runs = _get_runtime().workflow_runs
    if workflow_runs is None:
        raise WorkflowRunsNotBoundError
    return workflow_runs


def _get_export_steps() -> ExportSteps:
    exports = _get_runtime().exports
    if exports is None:
        raise ExportStepsNotBoundError
    return exports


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
    """Takes the id alone: a replay reads the request and the staged file again. A cancel
    is read from the record at each phase, and stops the import there."""
    if _mark_import_running(import_id) is not ImportStatus.RUNNING:
        return
    try:
        outcome = _read_and_save(import_id)
    except Exception:
        # A replay raises the step's recorded error again, so it records this same outcome.
        logger.exception("import %r stopped on a step that raised", import_id)
        outcome = _STEP_RAISED
    if outcome is not None:
        _record_import_outcome(import_id, outcome)


def _read_and_save(import_id: str) -> ImportOutcome | None:
    """None when the import stopped running before its save."""
    outcome = _read_staged_file(import_id)
    if outcome is not None:
        return outcome
    if _mark_import_saving(import_id) is not ImportStatus.RUNNING:
        return None
    return _save_read_network(import_id)


@DBOS.step()
def _mark_import_running(import_id: str) -> ImportStatus:
    return _get_import_steps().mark_running(import_id)


@DBOS.step()
def _read_staged_file(import_id: str) -> ImportOutcome | None:
    return _get_import_steps().read_staged_file(import_id)


@DBOS.step()
def _mark_import_saving(import_id: str) -> ImportStatus:
    return _get_import_steps().mark_saving(import_id)


@DBOS.step()
def _save_read_network(import_id: str) -> ImportOutcome:
    return _get_import_steps().save_read_network(import_id)


# The outcome step deletes a cancelled import's network, so a storage failure there is
# retried, rather than leaving the name held until the next start-up's sweep.
# Each attempt waits twice as long as the last: 1, 2 and 4 seconds.
@DBOS.step(
    retries_allowed=True,
    interval_seconds=1.0,
    backoff_rate=2.0,
    max_attempts=_IMPORT_OUTCOME_ATTEMPTS,
)
def _record_import_outcome(import_id: str, outcome: ImportOutcome) -> None:
    _get_import_steps().record_outcome(import_id, outcome)


@DBOS.workflow()
def export_durably(export_id: str) -> None:
    """Takes the id alone: a replay reads the request and the stored version again. A cancel
    is read before the write and while it runs, and stops the export there."""
    if _mark_export_running(export_id) is not ExportStatus.RUNNING:
        return
    outcome = _write_export_file(export_id)
    if outcome is not None:
        _record_export_outcome(export_id, outcome)


@DBOS.step()
def _mark_export_running(export_id: str) -> ExportStatus:
    return _get_export_steps().mark_running(export_id)


@DBOS.step()
def _write_export_file(export_id: str) -> ExportOutcome | None:
    return _get_export_steps().write_export_file(export_id)


@DBOS.step()
def _record_export_outcome(export_id: str, outcome: ExportOutcome) -> None:
    _get_export_steps().record_outcome(export_id, outcome)


@DBOS.workflow()
def run_workflow_durably(run_id: str) -> None:
    """Takes the run id alone: the engine reads the run and its code from storage again, and
    each recorded step answers from its record."""
    _get_workflow_runs().run(run_id, DbosStepRecorder())


@DBOS.workflow()
def run_scheduled_job(scheduled_at: datetime, job_name: str) -> None:
    """DBOS passes the time the schedule fired first and the schedule's context second."""
    if _is_a_newer_firing_waiting(job_name, scheduled_at):
        return
    _run_part_and_submit_the_next(job_name, scheduled_at, _FIRST_PART)


@DBOS.workflow()
def run_next_part_of_scheduled_job(job_name: str, scheduled_at: datetime, part: int) -> None:
    """Every part after the first, each its own workflow, so the queue's one slot frees
    between parts and an export waits for one part rather than a whole firing."""
    _run_part_and_submit_the_next(job_name, scheduled_at, part)


def _run_part_and_submit_the_next(job_name: str, scheduled_at: datetime, part: int) -> None:
    if _holds_scheduled_jobs() and not _run_part_of_scheduled_job(job_name):
        return
    if part < MAX_PARTS_PER_SCHEDULED_RUN:
        _submit_part_of_scheduled_job(job_name, scheduled_at, part + 1)


def _holds_scheduled_jobs() -> bool:
    """A process that listens to this queue for its exports alone holds no provider, so it
    hands the part on instead of answering for a job another process owns."""
    return bool(_get_runtime().scheduled_jobs)


def _submit_part_of_scheduled_job(job_name: str, scheduled_at: datetime, part: int) -> None:
    submit_root_workflow(
        _build_scheduled_part_workflow_id(job_name, scheduled_at, part),
        _queue_of_job.get(job_name, SCHEDULED_JOB_QUEUE_NAME),
        run_next_part_of_scheduled_job,
        job_name,
        scheduled_at,
        part,
    )


def _build_scheduled_part_workflow_id(job_name: str, scheduled_at: datetime, part: int) -> str:
    """The firing and the part, so a part submitted again after a recovery is the workflow
    DBOS already holds and runs once."""
    return f"{SCHEDULED_PART_PREFIX}{job_name}:{scheduled_at.isoformat()}:{part}"


@DBOS.step()
def _is_a_newer_firing_waiting(job_name: str, scheduled_at: datetime) -> bool:
    """A step, not a bare read, because a workflow must replay the same answer."""
    return any(
        _is_a_later_firing(workflow_id, job_name, scheduled_at)
        for workflow_id in _list_waiting_firings(job_name)
    )


def _list_waiting_firings(job_name: str) -> list[str]:
    """The id of every firing of this schedule that waits on the queue."""
    return [
        found.workflow_id
        for found in DBOS.list_workflows(
            schedule_name=job_name,
            status=WorkflowStatusString.ENQUEUED.value,
            load_input=False,
            load_output=False,
        )
    ]


def _is_a_later_firing(workflow_id: str, job_name: str, scheduled_at: datetime) -> bool:
    fired_at = _read_firing_time(workflow_id, job_name)
    return fired_at is not None and fired_at > scheduled_at


def _read_firing_time(workflow_id: str, job_name: str) -> datetime | None:
    """DBOS names a cron firing ``sched-<job>-<time>`` and a start-up firing
    ``sched-<job>-trigger-<time>``, and an id of another shape names no firing time."""
    prefix = f"{SCHEDULE_PREFIX}{job_name}-"
    if not workflow_id.startswith(prefix):
        return None
    stamp = workflow_id.removeprefix(prefix).removeprefix(_TRIGGER_MARK)
    try:
        return datetime.fromisoformat(stamp)
    except ValueError:
        return None


@DBOS.step()
def _run_part_of_scheduled_job(job_name: str) -> bool:
    try:
        return _get_scheduled_jobs(job_name).run_scheduled_job(job_name)
    except UnknownScheduledJobError:
        # A schedule stays in the system database after its job is gone.
        logger.warning("no scheduled job is named %r, so its run does nothing", job_name)
        return False


def _get_scheduled_jobs(job_name: str) -> ScheduledJobs:
    claimants = [
        provider
        for provider in _get_runtime().scheduled_jobs
        if any(job.name == job_name for job in provider.list_scheduled_jobs())
    ]
    if not claimants:
        raise UnknownScheduledJobError(job_name)
    if len(claimants) > 1:
        logger.warning(
            "%d scheduled job providers claim the job %r, so it runs the first one's work "
            "on the timing of whichever schedule DBOS kept",
            len(claimants),
            job_name,
        )
    return claimants[0]
