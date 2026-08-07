"""The retry loop lives in the workflow body, so DBOS checkpoints each attempt and
the count is not held in memory. These drive the workflow directly; the restart case
needs a real process kill and lives in the composer's acceptance suite.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import pytest
from tz_ps_durable_runner import DurableConfig, launch, shutdown
from tz_ps_durable_runner.runtime import run_solve
from tz_ps_models import FailureReason, JobId, NetworkModel, Outcome, RecordResult
from tz_ps_ports import TransientSolveError

_JOB_ID = JobId("job-1")


class FlakyWork:
    """Fails transiently for the first ``failures`` calls, then returns."""

    def __init__(self, failures: int) -> None:
        self._failures = failures
        self.calls = 0

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls += 1
        if self.calls <= self._failures:
            raise TransientSolveError(f"attempt {self.calls} failed")


class RecordingCompletion:
    def __init__(self) -> None:
        self.outcomes: list[Outcome] = []

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        self.outcomes.append(outcome)
        return RecordResult.APPLIED


@pytest.fixture
def quick_retries() -> DurableConfig:
    return DurableConfig(max_attempts=3, backoff_seconds=0.01, backoff_rate=1.0)


@pytest.fixture
def completion() -> RecordingCompletion:
    return RecordingCompletion()


def _launch(
    runtime_for: Any, work: FlakyWork, completion: RecordingCompletion, config: DurableConfig
) -> None:
    launch(runtime_for(work, completion=completion, config=config))


def test_a_transient_failure_is_retried_until_it_succeeds(
    runtime_for: Any,
    network: NetworkModel,
    completion: RecordingCompletion,
    quick_retries: DurableConfig,
) -> None:
    work = FlakyWork(failures=2)
    _launch(runtime_for, work, completion, quick_retries)
    try:
        run_solve(_JOB_ID, network, {})
    finally:
        shutdown()

    assert work.calls == 3


def test_a_successful_solve_records_nothing_through_the_completion_seam(
    runtime_for: Any,
    network: NetworkModel,
    completion: RecordingCompletion,
    quick_retries: DurableConfig,
) -> None:
    # The worker records its own success; the workflow only records exhaustion.
    work = FlakyWork(failures=0)
    _launch(runtime_for, work, completion, quick_retries)
    try:
        run_solve(_JOB_ID, network, {})
    finally:
        shutdown()

    assert completion.outcomes == []


def test_a_solve_that_keeps_failing_stops_at_the_configured_attempts(
    runtime_for: Any,
    network: NetworkModel,
    completion: RecordingCompletion,
    quick_retries: DurableConfig,
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion, quick_retries)
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {})
    finally:
        shutdown()

    assert work.calls == 3


def test_exhausting_the_attempts_records_retries_exhausted(
    runtime_for: Any,
    network: NetworkModel,
    completion: RecordingCompletion,
    quick_retries: DurableConfig,
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion, quick_retries)
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {})
    finally:
        shutdown()

    assert [outcome.failure_reason for outcome in completion.outcomes] == [
        FailureReason.RETRIES_EXHAUSTED
    ]


def test_one_attempt_configured_means_no_retry(
    runtime_for: Any, network: NetworkModel, completion: RecordingCompletion
) -> None:
    work = FlakyWork(failures=99)
    _launch(runtime_for, work, completion, DurableConfig(max_attempts=1))
    try:
        with pytest.raises(TransientSolveError):
            run_solve(_JOB_ID, network, {})
    finally:
        shutdown()

    assert work.calls == 1
