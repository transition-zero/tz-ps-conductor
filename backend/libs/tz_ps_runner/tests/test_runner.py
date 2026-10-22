"""The Runner composition root: solve delegates and the handlers record."""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    NetworkWarehouse,
    ProjectWarehouse,
    RunNotFoundError,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    Job,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    RecordResult,
    RunInput,
    RunTarget,
    StoredVersionInput,
    VersionId,
)
from tz_ps_runner import Executor, FailureReason, HandoverSpace, JobStatus, Outcome, Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))

BASELINE_REQUEST = RunRequest(input=StoredVersionInput(network=BASELINE), target=NewVersionTarget())


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


_CONCURRENT_REPLAYS = 8
_BLOCKED_COMPLETION_SECONDS = 0.2
_TIMEOUT_SECONDS = 5.0


class _RecordingExecutor:
    """Stands in for the durable executor, which claims the job before it enqueues and
    enqueues nothing when another dispatch already holds it."""

    def __init__(self, store: DurableRunStore) -> None:
        self.calls: list[str] = []
        self.dispatched: list[tuple[RunInput, RunTarget, Mapping[str, object]]] = []
        self._store = store
        self._lock = threading.Lock()

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        if self._store.record_dispatch(job_id, f"workflow-{job_id}") is not RecordResult.APPLIED:
            return
        with self._lock:
            self.calls.append(job_id)
            self.dispatched.append((input, target, params))


class _CompletingDuringTheRead(SqliteRunStore):
    """Completes the job from a second thread while ``get_latest_job`` is answering, which is
    the window a waiter registered after the read would be lost in."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.complete: Callable[[], None] = lambda: None
        self._has_completed = False

    def get_latest_job(self, run_id: str) -> Job:
        attempt = super().get_latest_job(run_id)
        if not self._has_completed:
            self._has_completed = True
            completion = threading.Thread(target=self.complete)
            completion.start()
            # Bounded: with the read inside the lock the completion cannot get past the
            # waiters it notifies until this call's caller has registered one.
            completion.join(timeout=_BLOCKED_COMPLETION_SECONDS)
        return attempt


def _runner_dispatching_to(
    run_store: RunStore, executor: Executor, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> Runner:
    return Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=executor,
        # Nothing here solves, so no handover is ever written into it.
        handover=HandoverSpace(InMemoryObjectStore()),
    )


def test_solve_creates_a_job_and_delegates_to_the_executor(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor, networks, projects)

    run_id = runner.solve(BASELINE_REQUEST)

    assert executor.calls == [runner.get_latest_job(run_id).job_id]


def test_solve_hands_the_executor_what_the_run_reads_and_where_it_writes(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor, networks, projects)
    asked = RunRequest(
        input=HandoverInput(framework="pypsa", keys=_build_keys("workflow-run/run-7/load")),
        target=HandoverTarget(keys=_build_keys("workflow-run/run-7/solve")),
        solve_params={"solver": "highs"},
    )

    runner.solve(asked)

    assert executor.dispatched == [(asked.input, asked.target, {"solver": "highs"})]


def test_solve_records_the_run_the_job_attempts(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    runner = _runner_dispatching_to(run_store, _RecordingExecutor(run_store), networks, projects)

    run_id = runner.solve(BASELINE_REQUEST.model_copy(update={"solve_params": {"solver": "highs"}}))

    run = run_store.get(run_id)
    assert (run.input, run.target) == (BASELINE_REQUEST.input, BASELINE_REQUEST.target)
    assert run.solve_params == {"solver": "highs"}


def test_a_replayed_idempotency_key_returns_the_first_job(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    runner = _runner_dispatching_to(run_store, _RecordingExecutor(run_store), networks, projects)

    first = runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")
    second = runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")

    assert second == first


def test_a_replayed_idempotency_key_does_not_dispatch_a_second_time(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor, networks, projects)

    run_id = runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")
    runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")

    assert executor.calls == [runner.get_latest_job(run_id).job_id]


def test_a_replayed_submission_dispatches_a_job_nothing_ran(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """A crash between recording the submission and handing it over leaves a job no
    executor ever saw; the client's retry is what repairs it."""
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor, networks, projects)
    stranded = run_store.submit(BASELINE_REQUEST, idempotency_key="retry-me")

    runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")

    assert executor.calls == [stranded.job_id]


def test_concurrent_replays_of_one_submission_start_one_workflow(
    run_store: DurableRunStore, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """Every caller can read the job as undispatched before any of them records one, so
    the store's claim is the only thing that separates them."""
    executor = _RecordingExecutor(run_store)
    runner = _runner_dispatching_to(run_store, executor, networks, projects)
    barrier = threading.Barrier(_CONCURRENT_REPLAYS)

    def replay() -> str:
        barrier.wait()
        return runner.solve(BASELINE_REQUEST, idempotency_key="retry-me")

    with ThreadPoolExecutor(max_workers=_CONCURRENT_REPLAYS) as pool:
        replayed = [pool.submit(replay) for _ in range(_CONCURRENT_REPLAYS)]
        run_ids = {future.result() for future in replayed}

    assert len(run_ids) == 1
    assert executor.calls == [runner.get_latest_job(run_ids.pop()).job_id]


def test_the_latest_job_is_the_run_s_most_recent_job(runner: Runner, run_id: str) -> None:
    runner.runs.create_job(run_id)
    retried = runner.runs.create_job(run_id)

    assert runner.get_latest_job(run_id).job_id == retried


def test_reading_an_unknown_run_raises(runner: Runner) -> None:
    with pytest.raises(RunNotFoundError):
        runner.get_status("nope")


def test_a_listed_run_carries_its_latest_attempt(runner: Runner, run_id: str) -> None:
    retried = runner.runs.create_job(run_id)

    assert [view.latest_attempt.job_id for view in runner.list_runs()] == [retried]


def test_record_outcome_records_the_outcome(runner: Runner, run_id: str) -> None:
    job_id = runner.runs.create_job(run_id)

    runner.record_outcome(job_id, Outcome.build_failure(FailureReason.INFEASIBLE))

    job = runner.runs.get_job(job_id)
    assert job.status is JobStatus.FAILED


def test_record_outcome_is_idempotent(runner: Runner, run_id: str) -> None:
    job_id = runner.runs.create_job(run_id)
    first = Outcome.build_success()

    runner.record_outcome(job_id, first)
    # A redelivery of the same terminal status is a no-op; first write wins.
    runner.record_outcome(job_id, Outcome.build_success())

    job = runner.runs.get_job(job_id)
    assert job.outcome == first


def test_a_successful_completion_finishes_the_run(runner: Runner, run_id: str) -> None:
    job_id = runner.runs.create_job(run_id)

    runner.record_outcome(job_id, Outcome.build_success())

    assert runner.get_run(run_id).finished_at is not None


def test_a_completion_during_the_read_still_resolves_the_waiter(
    database_url: str, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    """A completion landing between the store read and the registration would resolve
    nothing, and the caller would block until its own timeout."""
    store = _CompletingDuringTheRead(database_url)
    runner = _runner_dispatching_to(store, _RecordingExecutor(store), networks, projects)
    submission = store.submit(BASELINE_REQUEST)

    def complete() -> None:
        runner.record_outcome(submission.job_id, Outcome.build_success())

    store.complete = complete

    completion = runner.build_attempt_completion(submission.run_id)

    assert completion.future.result(timeout=_TIMEOUT_SECONDS) == Outcome.build_success()


def test_discarding_a_waiter_drops_the_attempt_it_was_keyed_on(runner: Runner, run_id: str) -> None:
    """A discard that re-read the run would pop the newer attempt's key and leave the
    original waiter for a completion nothing awaits."""
    completion = runner.build_attempt_completion(run_id)
    runner.runs.create_job(run_id)

    runner.discard_waiter(completion.job_id)
    runner.record_outcome(completion.job_id, Outcome.build_success())

    assert not completion.future.done()
