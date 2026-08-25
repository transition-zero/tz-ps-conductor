"""The retry loop lives in the workflow body, so DBOS checkpoints each attempt and
the count is not held in memory. These drive the workflow directly; the restart case
needs a real process kill and lives in the composer's acceptance suite.
"""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_durable_runner import DurableConfig, RetryPolicy, launch, shutdown
from tz_ps_durable_runner.runtime import run_solve
from tz_ps_models import FailureReason, JobId, NetworkRef, Outcome, RecordResult
from tz_ps_ports import Published, SolveAttempt, SolveTask, TransientSolveError

_JOB_ID = JobId("job-1")


class FlakyWork:
    """Fails transiently for the first ``failures`` calls, then returns."""

    def __init__(self, failures: int) -> None:
        self._failures = failures
        self.calls = 0

    def compute(self, task: SolveTask) -> SolveAttempt:
        self.calls += 1
        if self.calls <= self._failures:
            raise TransientSolveError(f"attempt {self.calls} failed")
        return SolveAttempt(Outcome.success(), None)

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        return Published(attempt.outcome, None)

    def record(self, job_id: JobId, published: Published) -> None:
        return None


class RecordingCompletion:
    def __init__(self) -> None:
        self.outcomes: list[Outcome] = []

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        self.outcomes.append(outcome)
        return RecordResult.APPLIED


@pytest.fixture
def quick_retries() -> RetryPolicy:
    return RetryPolicy(max_attempts=3, backoff_seconds=0.01, backoff_rate=1.0)


@pytest.fixture
def completion() -> RecordingCompletion:
    return RecordingCompletion()


def _launch(runtime_for: Any, work: FlakyWork, completion: RecordingCompletion) -> None:
    launch(runtime_for(work, completion=completion, config=DurableConfig()))


def test_a_transient_failure_is_retried_until_it_succeeds(
    runtime_for: Any,
    network: NetworkRef,
    completion: RecordingCompletion,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=2)
    _launch(runtime_for, work, completion)
    try:
        run_solve(_JOB_ID, network, {}, quick_retries, quick_retries)
    finally:
        shutdown()

    assert work.calls == 3


def test_a_successful_solve_records_nothing_through_the_completion_seam(
    runtime_for: Any,
    network: NetworkRef,
    completion: RecordingCompletion,
    quick_retries: RetryPolicy,
) -> None:
    # The worker records its own success; the workflow only records exhaustion.
    work = FlakyWork(failures=0)
    _launch(runtime_for, work, completion)
    try:
        run_solve(_JOB_ID, network, {}, quick_retries, quick_retries)
    finally:
        shutdown()

    assert completion.outcomes == []


def test_a_solve_that_keeps_failing_stops_at_the_policy_attempts(
    runtime_for: Any,
    network: NetworkRef,
    completion: RecordingCompletion,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion)
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {}, quick_retries, quick_retries)
    finally:
        shutdown()

    assert work.calls == 3


def test_exhausting_the_attempts_records_retries_exhausted(
    runtime_for: Any,
    network: NetworkRef,
    completion: RecordingCompletion,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion)
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {}, quick_retries, quick_retries)
    finally:
        shutdown()

    assert [outcome.failure_reason for outcome in completion.outcomes] == [
        FailureReason.RETRIES_EXHAUSTED
    ]


def test_one_attempt_in_the_policy_means_no_retry(
    runtime_for: Any, network: NetworkRef, completion: RecordingCompletion
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion)
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {}, RetryPolicy(1, 0.01, 1.0), RetryPolicy(1, 0.01, 1.0))
    finally:
        shutdown()

    assert work.calls == 1


def test_the_policy_is_the_one_passed_in_not_the_running_config(
    runtime_for: Any, network: NetworkRef, completion: RecordingCompletion
) -> None:
    work = FlakyWork(failures=99)
    launch(runtime_for(work, completion=completion, config=DurableConfig(max_attempts=1)))
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {}, RetryPolicy(3, 0.01, 1.0), RetryPolicy(1, 0.01, 1.0))
    finally:
        shutdown()

    assert work.calls == 3
