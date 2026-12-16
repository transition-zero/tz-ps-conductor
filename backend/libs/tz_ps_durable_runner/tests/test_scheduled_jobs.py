from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any

import pytest
from dbos import DBOS, SetWorkflowID, WorkflowStatusString
from dbos import _core as dbos_core
from dbos import _queue as dbos_queue
from tz_ps_durable_runner import runtime, start_durable_runtime, stop_durable_runtime
from tz_ps_durable_runner.runtime import (
    IN_PROCESS_JOB_QUEUE_NAME,
    SCHEDULED_JOB_QUEUE_NAME,
    DurableRuntime,
    _build_scheduled_part_workflow_id,
    _get_scheduled_jobs,
    run_scheduled_job,
)
from tz_ps_ports import JobSize, ScheduledJob, SolveSteps, UnknownScheduledJobError

_TIMEOUT_SECONDS = 30.0

_PART_LIMIT = 3

_RUNTIME_LOGGER = "tz_ps_durable_runner.runtime"

JOB = ScheduledJob("remove-deleted-networks", "0 */5 * * * *")

OTHER_JOB = ScheduledJob("fill-missing-figures", "0 0 * * * *")

FIRED_AT = datetime(2026, 11, 4, 12, 5, tzinfo=UTC)

EARLIER = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)

LATER = datetime(2026, 11, 4, 12, 10, tzinfo=UTC)

DUE_AT_START = ScheduledJob("fill-missing-answers", "0 */5 * * * *", is_due_at_start=True)

IN_PROCESS_JOB = ScheduledJob(
    "write-missing-query-answers", "0 */5 * * * *", size=JobSize.IN_PROCESS
)

_QUEUE_OF_EACH_SIZE = [
    (IN_PROCESS_JOB, IN_PROCESS_JOB_QUEUE_NAME),
    (JOB, SCHEDULED_JOB_QUEUE_NAME),
]


def _build_cron_firing_id(fired_at: datetime) -> str:
    return f"sched-{JOB.name}-{fired_at.isoformat()}"


def _build_start_firing_id(fired_at: datetime) -> str:
    return f"sched-{JOB.name}-trigger-{fired_at.isoformat()}"


class CountedJobs:
    """Answers that more is left until it has run ``parts`` parts."""

    def __init__(self, parts: int, job: ScheduledJob = JOB) -> None:
        self.parts = parts
        self.job = job
        self.runs: list[str] = []

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [self.job]

    def run_scheduled_job(self, name: str) -> bool:
        if name != self.job.name:
            raise UnknownScheduledJobError(name)
        self.runs.append(name)
        return len(self.runs) < self.parts


class OtherJobs:
    def __init__(self, job: ScheduledJob = OTHER_JOB) -> None:
        self.job = job
        self.runs: list[str] = []

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [self.job]

    def run_scheduled_job(self, name: str) -> bool:
        self.runs.append(name)
        return False


@pytest.fixture()
def start_with_jobs(
    runtime_for: Callable[..., DurableRuntime], recording_work: Callable[[], SolveSteps]
) -> Callable[[tuple[CountedJobs | OtherJobs, ...]], None]:
    def start(jobs: tuple[CountedJobs | OtherJobs, ...]) -> None:
        start_durable_runtime(runtime_for(recording_work(), scheduled_jobs=jobs))

    return start


def _wait_until(condition: Callable[[], bool], waiting_for: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.02)
    raise AssertionError(f"{waiting_for} did not hold in {_TIMEOUT_SECONDS:.0f} seconds")


@pytest.mark.parametrize(
    ("waiting", "expected_parts"),
    [
        ([_build_cron_firing_id(LATER)], 0),
        ([_build_start_firing_id(LATER)], 0),
        ([_build_cron_firing_id(EARLIER)], 3),
        ([], 3),
    ],
    ids=["newer-cron-firing", "newer-start-firing", "older-firing", "nothing-waiting"],
)
def test_a_firing_does_no_part_only_when_a_newer_firing_of_the_job_waits(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    monkeypatch: pytest.MonkeyPatch,
    waiting: list[str],
    expected_parts: int,
) -> None:
    """A long firing holds the queue's one slot while more firings queue behind it. Each
    waiting firing re-finds the same work, so only the newest of them has to run."""
    # Arrange
    jobs = CountedJobs(parts=3)
    start_with_jobs((jobs,))
    monkeypatch.setattr(runtime, "_list_waiting_firings", lambda job_name: waiting)

    # Act
    try:
        handle = DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
        handle.get_result()
        _wait_until(lambda: len(jobs.runs) == expected_parts, "the job ran its parts")
    finally:
        stop_durable_runtime()

    # Assert
    assert jobs.runs == [JOB.name] * expected_parts


@pytest.mark.parametrize(
    ("job", "expected_triggers"),
    [(DUE_AT_START, [DUE_AT_START.name]), (OTHER_JOB, [])],
    ids=["due-at-start-fires-once", "cron-only-does-not-fire"],
)
def test_only_a_job_due_at_start_fires_once_when_the_process_starts(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    monkeypatch: pytest.MonkeyPatch,
    job: ScheduledJob,
    expected_triggers: list[str],
) -> None:
    """The schedules are recorded first, because a trigger of a schedule the system
    database does not hold yet raises."""
    # Arrange
    triggered: list[tuple[str, list[str]]] = []

    def record(schedule_name: str) -> None:
        triggered.append((schedule_name, [held["schedule_name"] for held in DBOS.list_schedules()]))

    monkeypatch.setattr(DBOS, "trigger_schedule", record)

    # Act
    start_with_jobs((OtherJobs(job),))
    stop_durable_runtime()

    # Assert
    assert [name for name, _ in triggered] == expected_triggers
    assert all(name in held for name, held in triggered)


def test_a_start_that_submits_no_firing_still_saves_every_schedule(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A caller that waits on one firing submits its own, so this start submits none; the
    cron still fires the job later, which the saved schedule carries."""
    # Arrange
    triggered: list[str] = []
    monkeypatch.setattr(DBOS, "trigger_schedule", lambda name: triggered.append(name))

    # Act
    start_durable_runtime(
        runtime_for(
            recording_work(),
            scheduled_jobs=(OtherJobs(DUE_AT_START),),
            submits_the_jobs_due_at_start=False,
        )
    )
    saved = [held["schedule_name"] for held in DBOS.list_schedules()]
    stop_durable_runtime()

    # Assert
    assert triggered == []
    assert saved == [DUE_AT_START.name]


def test_a_scheduled_job_runs_a_part_at_a_time_until_nothing_is_left(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    # Arrange
    jobs = CountedJobs(parts=3)
    start_with_jobs((jobs,))

    # Act
    try:
        DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
        _wait_until(lambda: len(jobs.runs) == 3, "the job ran three parts")
    finally:
        stop_durable_runtime()

    # Assert
    assert jobs.runs == [JOB.name] * 3


def test_each_part_after_the_first_runs_as_a_workflow_of_its_own(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    """The queue's one slot then frees between parts, so an export waits for one part."""
    # Arrange
    jobs = CountedJobs(parts=3)
    start_with_jobs((jobs,))

    # Act
    try:
        DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
        _wait_until(lambda: len(jobs.runs) == 3, "the job ran three parts")
        ended = {workflow.workflow_id for workflow in DBOS.list_workflows()}
    finally:
        stop_durable_runtime()

    # Assert
    assert {_build_scheduled_part_workflow_id(JOB.name, FIRED_AT, part) for part in (2, 3)} <= ended


def _has_ended(workflow_id: str) -> bool:
    ended = WorkflowStatusString.SUCCESS.value
    return any(
        workflow.workflow_id == workflow_id and workflow.status == ended
        for workflow in DBOS.list_workflows()
    )


def test_a_scheduled_run_stops_at_its_part_limit(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The last part's workflow ends before the assert, so the part over the limit is
    absent because nothing submitted it, not because the test did not wait."""
    # Arrange
    monkeypatch.setattr(runtime, "MAX_PARTS_PER_SCHEDULED_RUN", _PART_LIMIT)
    jobs = CountedJobs(parts=_PART_LIMIT + 1)
    last = _build_scheduled_part_workflow_id(JOB.name, FIRED_AT, _PART_LIMIT)
    start_with_jobs((jobs,))

    # Act
    try:
        DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
        _wait_until(lambda: _has_ended(last), "the last part of the firing ended")
        submitted = {workflow.workflow_id for workflow in DBOS.list_workflows()}
    finally:
        stop_durable_runtime()

    # Assert
    assert len(jobs.runs) == _PART_LIMIT
    assert _build_scheduled_part_workflow_id(JOB.name, FIRED_AT, _PART_LIMIT + 1) not in submitted


def test_a_process_holding_no_provider_hands_the_part_on(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    dbos_errors: list[logging.LogRecord],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Two processes against one database share the queue, and only one holds the
    providers, so the other must lose the part rather than answer for the job."""
    # Arrange
    start_with_jobs(())

    # Act
    with caplog.at_level(logging.WARNING, logger=_RUNTIME_LOGGER):
        try:
            handle = DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
            handle.get_result()
            enqueued = {workflow.workflow_id for workflow in DBOS.list_workflows()}
        finally:
            stop_durable_runtime()

    # Assert
    assert dbos_errors == []
    assert [record for record in caplog.records if record.name == _RUNTIME_LOGGER] == []
    assert _build_scheduled_part_workflow_id(JOB.name, FIRED_AT, 2) in enqueued


def test_a_run_of_a_job_no_backend_holds_ends_with_a_warning(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    run_through_dbos: Callable[..., None],
    dbos_errors: list[logging.LogRecord],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A schedule stays in the system database after its job is gone."""
    # Arrange
    start_with_jobs((CountedJobs(parts=1),))

    # Act
    with caplog.at_level(logging.WARNING, logger=_RUNTIME_LOGGER):
        try:
            run_through_dbos(run_scheduled_job, FIRED_AT, "gone")
        finally:
            stop_durable_runtime()

    # Assert
    assert dbos_errors == []
    assert any("'gone'" in record.getMessage() for record in caplog.records)


def test_a_runtime_with_scheduled_jobs_applies_their_schedules_to_their_queue(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    # Act
    start_with_jobs((CountedJobs(parts=1),))

    # Assert
    try:
        (schedule,) = DBOS.list_schedules(schedule_name_prefix=JOB.name)
        assert schedule["schedule"] == JOB.cron
        assert schedule["queue_name"] == SCHEDULED_JOB_QUEUE_NAME
        assert schedule["context"] == JOB.name
    finally:
        stop_durable_runtime()


@pytest.mark.parametrize(
    "queue_name",
    [SCHEDULED_JOB_QUEUE_NAME, IN_PROCESS_JOB_QUEUE_NAME],
    ids=["solve-sized-queue", "in-process-queue"],
)
def test_a_scheduled_job_queue_runs_one_job_at_a_time_across_every_process(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    queue_name: str,
) -> None:
    # Act
    start_with_jobs((CountedJobs(parts=1),))

    # Assert
    try:
        queue = DBOS.retrieve_queue(queue_name)
        assert queue is not None
        assert queue.global_concurrency == 1
    finally:
        stop_durable_runtime()


@pytest.mark.parametrize(
    ("jobs", "is_listened"),
    [((), False), ((CountedJobs(parts=1),), True)],
    ids=["without-jobs-leaves-their-queue", "with-jobs-listens-to-their-queue"],
)
def test_only_a_runtime_with_scheduled_jobs_takes_runs_from_their_queue(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    monkeypatch: pytest.MonkeyPatch,
    jobs: tuple[CountedJobs, ...],
    is_listened: bool,
) -> None:
    # Arrange
    calls: list[Sequence[str]] = []
    listen_queues = DBOS.listen_queues

    def record_then_listen(queues: Sequence[str]) -> None:
        calls.append(list(queues))
        listen_queues(queues)

    monkeypatch.setattr(DBOS, "listen_queues", record_then_listen)

    # Act
    start_with_jobs(jobs)
    stop_durable_runtime()

    # Assert
    (queues,) = calls
    assert (SCHEDULED_JOB_QUEUE_NAME in queues) is is_listened


def test_a_runtime_without_scheduled_jobs_applies_no_schedule(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    # Act
    start_with_jobs(())

    # Assert
    try:
        assert DBOS.list_schedules() == []
    finally:
        stop_durable_runtime()


def test_every_provider_has_its_jobs_scheduled(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    # Act
    start_with_jobs((CountedJobs(parts=1), OtherJobs()))

    # Assert
    try:
        schedules = {
            schedule["schedule_name"]: schedule["schedule"] for schedule in DBOS.list_schedules()
        }
        assert schedules == {JOB.name: JOB.cron, OTHER_JOB.name: OTHER_JOB.cron}
    finally:
        stop_durable_runtime()


@pytest.mark.parametrize(
    ("job_name", "expected_runs"),
    [(JOB.name, ([JOB.name], [])), (OTHER_JOB.name, ([], [OTHER_JOB.name]))],
    ids=["first-provider", "second-provider"],
)
def test_a_run_goes_to_the_provider_that_holds_the_job(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    run_through_dbos: Callable[..., None],
    job_name: str,
    expected_runs: tuple[list[str], list[str]],
) -> None:
    # Arrange
    first = CountedJobs(parts=1)
    second = OtherJobs()
    start_with_jobs((first, second))

    # Act
    try:
        run_through_dbos(run_scheduled_job, FIRED_AT, job_name)
    finally:
        stop_durable_runtime()

    # Assert
    assert (first.runs, second.runs) == expected_runs


def test_a_run_of_a_job_no_provider_holds_ends_with_a_warning(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    run_through_dbos: Callable[..., None],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Two providers, so the lookup itself refuses the name. The first one answers any
    name it is given, so a lookup that fell back to it would run the wrong work."""
    # Arrange
    first = OtherJobs()
    second = CountedJobs(parts=1)
    start_with_jobs((first, second))

    # Act
    with caplog.at_level(logging.WARNING, logger=_RUNTIME_LOGGER):
        try:
            run_through_dbos(run_scheduled_job, FIRED_AT, "no-such-job")
        finally:
            stop_durable_runtime()

    # Assert
    assert (first.runs, second.runs) == ([], [])
    assert any(
        "no-such-job" in record.getMessage() and "no scheduled job" in record.getMessage()
        for record in caplog.records
    )


def test_a_job_name_that_two_providers_hold_ends_with_a_warning_naming_it(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    run_through_dbos: Callable[..., None],
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    start_with_jobs((CountedJobs(parts=1), OtherJobs(JOB)))

    # Act
    with caplog.at_level(logging.WARNING, logger=_RUNTIME_LOGGER):
        try:
            run_through_dbos(run_scheduled_job, FIRED_AT, JOB.name)
        finally:
            stop_durable_runtime()

    # Assert
    assert any(
        repr(JOB.name) in record.getMessage() and "claim" in record.getMessage()
        for record in caplog.records
    )


def test_the_routing_refuses_a_job_name_no_provider_claims(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
) -> None:
    """The first provider answers any name it is given, so a routing that fell back to it
    would run the wrong work."""
    # Arrange
    start_with_jobs((OtherJobs(), CountedJobs(parts=1)))

    # Act, Assert
    try:
        assert _get_scheduled_jobs(JOB.name).run_scheduled_job(JOB.name) is False
        with pytest.raises(UnknownScheduledJobError):
            _get_scheduled_jobs("not-a-job")
    finally:
        stop_durable_runtime()


@pytest.mark.parametrize(
    ("job", "expected_queue"), _QUEUE_OF_EACH_SIZE, ids=["in-process", "solve-sized"]
)
def test_a_job_is_scheduled_on_the_queue_its_size_names(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    job: ScheduledJob,
    expected_queue: str,
) -> None:
    # Act
    start_with_jobs((CountedJobs(parts=1, job=job),))

    # Assert
    try:
        (schedule,) = DBOS.list_schedules(schedule_name_prefix=job.name)
        assert schedule["queue_name"] == expected_queue
    finally:
        stop_durable_runtime()


@pytest.mark.parametrize(
    ("job", "expected_queue"), _QUEUE_OF_EACH_SIZE, ids=["in-process", "solve-sized"]
)
def test_each_part_after_the_first_goes_on_the_queue_the_job_size_names(
    start_with_jobs: Callable[[tuple[CountedJobs | OtherJobs, ...]], None],
    job: ScheduledJob,
    expected_queue: str,
) -> None:
    """The part runs as well as waits, which shows that a process holding the job listens
    to the queue its size names."""
    # Arrange
    jobs = CountedJobs(parts=2, job=job)
    start_with_jobs((jobs,))

    # Act
    try:
        DBOS.start_workflow(run_scheduled_job, FIRED_AT, job.name)
        _wait_until(lambda: len(jobs.runs) == 2, "the job ran both of its parts")
        queues = _list_queues_of_the_second_part(job.name)
    finally:
        stop_durable_runtime()

    # Assert
    assert queues == {expected_queue}


def _list_queues_of_the_second_part(job_name: str) -> set[str | None]:
    second = _build_scheduled_part_workflow_id(job_name, FIRED_AT, 2)
    return {
        workflow.queue_name for workflow in DBOS.list_workflows() if workflow.workflow_id == second
    }


class SlowJobs:
    """One part that holds its thread for a while after it has started."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.ended = threading.Event()

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [JOB]

    def run_scheduled_job(self, name: str) -> bool:
        self.started.set()
        time.sleep(0.5)
        self.ended.set()
        return False


def test_a_stop_in_the_test_process_waits_for_the_running_part_of_a_scheduled_job(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
) -> None:
    """The wait is tz_ps_testing's, not the server's: a part left running would checkpoint
    into the next test's DBOS and log an ERROR there."""
    # Arrange
    jobs = SlowJobs()
    start_durable_runtime(runtime_for(recording_work(), scheduled_jobs=(jobs,)))
    try:
        with SetWorkflowID(_build_cron_firing_id(FIRED_AT)):
            DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)
        _wait_until(jobs.started.is_set, "the part started")

        # Act
        stop_durable_runtime()

        # Assert
        assert jobs.ended.is_set()
    finally:
        stop_durable_runtime()


def _hold_until_the_stop(monkeypatch: pytest.MonkeyPatch) -> Callable[[], None]:
    """A wait that returns a while after ``DBOS.destroy`` is called, so a step held by it
    comes after the drain has first looked for running parts."""
    stop_began = threading.Event()
    destroy = DBOS.destroy

    def mark_then_destroy(cls: type[DBOS], /, **kwargs: Any) -> None:
        stop_began.set()
        destroy(**kwargs)

    monkeypatch.setattr(DBOS, "destroy", classmethod(mark_then_destroy))

    def wait() -> None:
        stop_began.wait(_TIMEOUT_SECONDS)
        time.sleep(0.2)

    return wait


def test_a_stop_in_the_test_process_waits_for_a_part_whose_thread_has_not_begun_it(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DBOS counts a workflow as active only once the thread it was handed to begins it."""
    # Arrange
    jobs = SlowJobs()
    firing_id = _build_cron_firing_id(FIRED_AT)
    start_durable_runtime(runtime_for(recording_work(), scheduled_jobs=(jobs,)))
    try:
        wait_for_the_stop = _hold_until_the_stop(monkeypatch)
        assert runtime._dbos is not None
        active = runtime._dbos._active_workflows_set
        add = active.add

        def add_after_the_stop(workflow_id: str, *args: Any) -> Any:
            if workflow_id == firing_id:
                wait_for_the_stop()
            return add(workflow_id, *args)

        monkeypatch.setattr(active, "add", add_after_the_stop)
        with SetWorkflowID(firing_id):
            DBOS.start_workflow(run_scheduled_job, FIRED_AT, JOB.name)

        # Act
        stop_durable_runtime()

        # Assert
        assert jobs.ended.is_set()
    finally:
        stop_durable_runtime()


def test_a_stop_in_the_test_process_waits_for_a_part_the_queue_is_handing_over(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A queue's thread claims a part before it hands the part to a thread to run."""
    # Arrange
    jobs = SlowJobs()
    firing_id = _build_cron_firing_id(FIRED_AT)
    handing_over = threading.Event()
    wait_for_the_stop = _hold_until_the_stop(monkeypatch)
    execute = dbos_core.execute_dequeued_workflow

    def execute_after_the_stop(dbos: DBOS, status: Any, *args: Any) -> Any:
        if status["workflow_uuid"] == firing_id:
            handing_over.set()
            wait_for_the_stop()
        return execute(dbos, status, *args)

    monkeypatch.setattr(dbos_queue, "execute_dequeued_workflow", execute_after_the_stop)
    start_durable_runtime(runtime_for(recording_work(), scheduled_jobs=(jobs,)))
    try:
        with SetWorkflowID(firing_id):
            DBOS.enqueue_workflow(SCHEDULED_JOB_QUEUE_NAME, run_scheduled_job, FIRED_AT, JOB.name)
        _wait_until(handing_over.is_set, "the queue claimed the part")

        # Act
        stop_durable_runtime()

        # Assert
        assert jobs.ended.is_set()
    finally:
        stop_durable_runtime()


def test_a_stop_in_the_test_process_passes_over_a_queue_thread_not_yet_begun(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DBOS's queue manager can be starting a queue's thread as the drain looks for them,
    and ``threading.enumerate`` lists a thread from its start, before it can be joined."""
    # Arrange
    start_durable_runtime(runtime_for(recording_work()))
    try:
        starting = threading.Thread(
            target=lambda *_: None, args=(runtime._dbos,), name="queue-worker-starting"
        )
        enumerate_threads = threading.enumerate
        monkeypatch.setattr(threading, "enumerate", lambda: [*enumerate_threads(), starting])

        # Act
        stop_durable_runtime()

        # Assert
        assert runtime._runtime is None
    finally:
        stop_durable_runtime()


class _JoinRecordingThread(threading.Thread):
    was_joined = False

    def join(self, timeout: float | None = None) -> None:
        self.was_joined = True
        super().join(timeout)


def test_a_stop_in_the_test_process_passes_over_a_queue_thread_of_an_earlier_dbos(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
) -> None:
    """A DBOS whose database was dropped leaves a queue's thread retrying it for good, and
    a join of that thread costs every later stop in the process the whole wait."""
    # Arrange
    released = threading.Event()
    left_behind = _JoinRecordingThread(
        target=lambda *_: released.wait(_TIMEOUT_SECONDS),
        # Not DBOS(...), which returns the instance already running.
        args=(released, object.__new__(DBOS)),
        name="queue-worker-left-behind",
        daemon=True,
    )
    left_behind.start()
    start_durable_runtime(runtime_for(recording_work()))
    try:
        # Act
        stop_durable_runtime()

        # Assert
        assert not left_behind.was_joined
    finally:
        released.set()
        stop_durable_runtime()


def test_a_stop_in_the_test_process_refuses_a_queue_thread_that_names_no_dbos(
    runtime_for: Callable[..., DurableRuntime],
    recording_work: Callable[[], SolveSteps],
) -> None:
    # Arrange
    released = threading.Event()
    unowned = threading.Thread(
        target=released.wait, args=(_TIMEOUT_SECONDS,), name="queue-worker-unowned", daemon=True
    )
    unowned.start()
    start_durable_runtime(runtime_for(recording_work()))
    try:
        # Act / Assert
        with pytest.raises(TypeError, match="queue's thread"):
            stop_durable_runtime()
    finally:
        released.set()
        stop_durable_runtime()
