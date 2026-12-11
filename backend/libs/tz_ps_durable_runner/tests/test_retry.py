"""The retry loop lives in the workflow body, so DBOS checkpoints each attempt and
the count is not held in memory. These drive the workflow directly; the restart case
needs a real process kill and lives in the conductor's acceptance suite.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from typing import Any, override

import pytest
from dbos import DBOS, WorkflowStatusString
from tz_ps_durable_runner import (
    DurableConfig,
    RetryPolicy,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_durable_runner.errors import PublishFailedError
from tz_ps_durable_runner.runtime import solve_durably
from tz_ps_models import FailureReason, NewVersionTarget, Outcome, StoredVersionInput
from tz_ps_ports import (
    Published,
    SolveAttempt,
    SolveSteps,
    SolveStoppedError,
    SolveTask,
    TransientSolveError,
    build_log_context,
)

_JOB_ID = "job-1"
_RUNTIME_LOGGER = "tz_ps_durable_runner.runtime"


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


class _StoppedWork:
    def solve(self, task: SolveTask) -> SolveAttempt:
        raise SolveStoppedError

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        return Published(attempt.outcome, None)

    def record_outcome(self, job_id: str, published: Published) -> None:
        return None


@pytest.fixture
def quick_retries() -> RetryPolicy:
    return RetryPolicy(max_attempts=3, backoff_seconds=0.01, backoff_rate=1.0)


def _start(runtime_for: Any, work: SolveSteps) -> None:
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


class _RecordContexts(logging.Handler):
    """Each record with the ids of ``set_log_context`` when it was made."""

    def __init__(self) -> None:
        super().__init__()
        self.records: list[tuple[logging.LogRecord, dict[str, str]]] = []

    @override
    def emit(self, record: logging.LogRecord) -> None:
        self.records.append((record, build_log_context()))


@pytest.fixture
def runtime_records() -> Iterator[_RecordContexts]:
    logger = logging.getLogger(_RUNTIME_LOGGER)
    level = logger.level
    handler = _RecordContexts()
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    yield handler
    logger.removeHandler(handler)
    logger.setLevel(level)


class _UnstorableWork(FlakyWork):
    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        return Published(Outcome.build_failure(FailureReason.STORAGE_ERROR, "disk full"), None)


def _summarise(records: _RecordContexts) -> list[tuple[int, str, dict[str, str]]]:
    return [(record.levelno, record.getMessage(), context) for record, context in records.records]


def test_each_transient_retry_logs_one_warning_with_its_attempt_and_backoff(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
    runtime_records: _RecordContexts,
) -> None:
    # Arrange
    work = FlakyWork(failures=2)
    _start(runtime_for, work)

    # Act
    try:
        solve_durably(_JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries)
    finally:
        stop_durable_runtime()

    # Assert
    assert _summarise(runtime_records) == [
        (
            logging.WARNING,
            f"job {_JOB_ID!r} attempt {attempt} failed transiently, retrying in 0.01 seconds: "
            f"attempt {attempt} failed",
            {"job": _JOB_ID},
        )
        for attempt in (1, 2)
    ]


def test_a_publish_that_cannot_store_logs_each_retry_and_one_error_naming_the_job(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
    runtime_records: _RecordContexts,
) -> None:
    # Arrange
    work = _UnstorableWork(failures=0)
    _start(runtime_for, work)

    # Act
    try:
        with pytest.raises(PublishFailedError):
            solve_durably(
                _JOB_ID, stored_version, NewVersionTarget(), {}, quick_retries, quick_retries
            )
    finally:
        stop_durable_runtime()

    # Assert
    retries = [
        (
            logging.WARNING,
            f"job {_JOB_ID!r} could not store its results on publish attempt {attempt}, "
            "retrying in 0.01 seconds",
            {"job": _JOB_ID},
        )
        for attempt in (1, 2)
    ]
    failure = (
        logging.ERROR,
        f"job {_JOB_ID!r} could not store its results: disk full",
        {"job": _JOB_ID},
    )
    assert _summarise(runtime_records) == [*retries, failure]


def test_running_out_of_attempts_is_one_error_naming_the_job_and_none_from_dbos(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
    runtime_records: _RecordContexts,
    dbos_errors: list[logging.LogRecord],
    run_through_dbos: Callable[..., None],
) -> None:
    # Arrange
    _start(runtime_for, FlakyWork(failures=99))

    # Act
    try:
        run_through_dbos(
            solve_durably,
            _JOB_ID,
            stored_version,
            NewVersionTarget(),
            {},
            quick_retries,
            quick_retries,
        )
    finally:
        stop_durable_runtime()

    # Assert
    errors = [entry for entry in _summarise(runtime_records) if entry[0] >= logging.ERROR]
    assert errors == [
        (
            logging.ERROR,
            f"job {_JOB_ID!r} failed transiently on all 3 attempts: attempt 3 failed",
            {"job": _JOB_ID},
        )
    ]
    assert dbos_errors == []


def test_a_publish_that_cannot_store_leaves_dbos_nothing_to_log(
    runtime_for: Any,
    stored_version: StoredVersionInput,
    quick_retries: RetryPolicy,
    dbos_errors: list[logging.LogRecord],
    run_through_dbos: Callable[..., None],
) -> None:
    # Arrange
    _start(runtime_for, _UnstorableWork(failures=0))

    # Act
    try:
        run_through_dbos(
            solve_durably,
            _JOB_ID,
            stored_version,
            NewVersionTarget(),
            {},
            quick_retries,
            quick_retries,
        )
    finally:
        stop_durable_runtime()

    # Assert
    assert dbos_errors == []


def test_a_solve_the_stop_of_its_process_ended_leaves_its_workflow_pending(
    runtime_for: Any, stored_version: StoredVersionInput, quick_retries: RetryPolicy
) -> None:
    """A take-over continues only a pending workflow, so one that DBOS recorded an end for
    would leave its job running for good."""
    # Arrange
    _start(runtime_for, _StoppedWork())

    try:
        # Act
        handle = DBOS.start_workflow(
            solve_durably,
            _JOB_ID,
            stored_version,
            NewVersionTarget(),
            {},
            quick_retries,
            quick_retries,
        )
        with pytest.raises(SolveStoppedError):
            handle.get_result()

        # Assert
        assert handle.get_status().status == WorkflowStatusString.PENDING.value
    finally:
        stop_durable_runtime()
