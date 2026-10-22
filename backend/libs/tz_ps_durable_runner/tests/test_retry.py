"""The retry loop lives in the workflow body, so DBOS checkpoints each attempt and
the count is not held in memory. These drive the workflow directly; the restart case
needs a real process kill and lives in the composer's acceptance suite.
"""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_durable_runner import (
    DurableConfig,
    RetryPolicy,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_durable_runner.runtime import solve_durably
from tz_ps_models import FailureReason, NewVersionTarget, Outcome, StoredVersionInput
from tz_ps_ports import Published, SolveAttempt, SolveTask, TransientSolveError

_JOB_ID = "job-1"


class FlakyWork:
    """Fails transiently for the first ``failures`` calls, then returns."""

    def __init__(self, failures: int) -> None:
        self._failures = failures
        self.calls = 0
        self.attempts: list[int] = []
        self.recorded: list[Outcome] = []

    def solve(self, task: SolveTask) -> SolveAttempt:
        self.calls += 1
        self.attempts.append(task.attempt)
        if self.calls <= self._failures:
            raise TransientSolveError(f"attempt {self.calls} failed")
        return SolveAttempt(Outcome.build_success(), None)

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        return Published(attempt.outcome, None)

    def record_outcome(self, job_id: str, published: Published) -> None:
        self.recorded.append(published.outcome)


@pytest.fixture
def quick_retries() -> RetryPolicy:
    return RetryPolicy(max_attempts=3, backoff_seconds=0.01, backoff_rate=1.0)


def _start(runtime_for: Any, work: FlakyWork) -> None:
    start_durable_runtime(runtime_for(work, config=DurableConfig()))


def test_a_transient_failure_is_retried_until_it_succeeds(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=2)
    _start(runtime_for, work)
    try:
        solve_durably(_JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries)
    finally:
        stop_durable_runtime()

    assert work.calls == 3


def test_each_retry_is_given_the_next_attempt_number(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=2)
    _start(runtime_for, work)
    try:
        solve_durably(_JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries)
    finally:
        stop_durable_runtime()

    assert work.attempts == [1, 2, 3]


def test_a_successful_solve_is_recorded_once(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=0)
    _start(runtime_for, work)
    try:
        solve_durably(_JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries)
    finally:
        stop_durable_runtime()

    assert [outcome.is_success for outcome in work.recorded] == [True]


def test_a_solve_that_keeps_failing_stops_at_the_policy_attempts(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=99)
    _start(runtime_for, work)
    try:
        with pytest.raises(TransientSolveError):
            solve_durably(
                _JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries
            )
    finally:
        stop_durable_runtime()

    assert work.calls == 3


def test_exhausting_the_attempts_records_retries_exhausted(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
) -> None:
    work = FlakyWork(failures=99)
    _start(runtime_for, work)
    try:
        with pytest.raises(TransientSolveError):
            solve_durably(
                _JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries
            )
    finally:
        stop_durable_runtime()

    assert [outcome.failure_reason for outcome in work.recorded] == [
        FailureReason.RETRIES_EXHAUSTED
    ]


def test_one_attempt_in_the_policy_means_no_retry(
    runtime_for: Any, stored_version: StoredVersionInput
) -> None:
    work = FlakyWork(failures=99)
    _start(runtime_for, work)
    try:
        with pytest.raises(TransientSolveError):
            solve_durably(
                _JOB_ID,
                stored_version,
                NewVersionTarget(),
                {},
                RetryPolicy(1, 0.01, 1.0),
                RetryPolicy(1, 0.01, 1.0),
            )
    finally:
        stop_durable_runtime()

    assert work.calls == 1


def test_the_policy_is_the_one_passed_in_not_the_running_config(
    runtime_for: Any, stored_version: StoredVersionInput
) -> None:
    work = FlakyWork(failures=99)
    start_durable_runtime(runtime_for(work, config=DurableConfig(max_attempts=1)))
    try:
        with pytest.raises(TransientSolveError):
            solve_durably(
                _JOB_ID,
                stored_version,
                NewVersionTarget(),
                {},
                RetryPolicy(3, 0.01, 1.0),
                RetryPolicy(1, 0.01, 1.0),
            )
    finally:
        stop_durable_runtime()

    assert work.calls == 3
