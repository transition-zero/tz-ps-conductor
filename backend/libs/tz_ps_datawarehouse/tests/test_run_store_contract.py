"""The RunStore contract, exercised against every adapter that claims it.

A new backend joins via the `run_store` fixture's params, not by copying assertions.
"""

from __future__ import annotations

import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

import pytest
from pydantic import JsonValue
from tz_ps_datawarehouse import (
    IdempotencyConflictError,
    RunFilter,
    RunNameSpan,
    RunNotFoundError,
    RunRequest,
    RunStore,
    UnknownJobError,
)
from tz_ps_datawarehouse.adapters.outbound._run_statements import SPANS_PER_QUERY
from tz_ps_models import (
    FailureReason,
    HandoverInput,
    HandoverTarget,
    JobAttempt,
    JobStatus,
    LogLine,
    LogSource,
    NetworkKey,
    NetworkRef,
    NewVersionTarget,
    NulCharacterError,
    Outcome,
    RecordResult,
    RunLog,
    RunMeasurements,
    RunWarning,
    StoredVersionInput,
    UnpinnedNetworkError,
    VersionId,
)
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
EXPANSION = NetworkRef(project="acme", name="expansion", version_id=VersionId("v1"))


HANDOVER_INPUT = HandoverInput(
    framework="pypsa", keys=build_handover_keys("workflow-run/run-7/load")
)
HANDOVER_TARGET = HandoverTarget(keys=build_handover_keys("workflow-run/run-7/solve"))


def _request_for(
    network: NetworkRef,
    solve_params: dict[str, JsonValue] | None = None,
    method: str = "optimize",
) -> RunRequest:
    return RunRequest(
        input=StoredVersionInput(network=network),
        target=NewVersionTarget(),
        solve_params=solve_params or {},
        method=method,
    )


REQUEST = _request_for(BASELINE)

EVERY_KIND = {
    "stored version into a new version": REQUEST,
    "stored version into a handover": RunRequest(
        method="optimize", input=StoredVersionInput(network=BASELINE), target=HANDOVER_TARGET
    ),
    "handover into a new version": RunRequest(
        method="optimize", input=HANDOVER_INPUT, target=NewVersionTarget()
    ),
    "handover into a handover": RunRequest(
        method="optimize", input=HANDOVER_INPUT, target=HANDOVER_TARGET
    ),
    "handovers that name run values": RunRequest(
        method="optimize",
        input=HandoverInput(
            framework="pypsa", keys=build_handover_keys_with_run_values("workflow-run/run-7/solve")
        ),
        target=HandoverTarget(keys=build_handover_keys_with_run_values("workflow-run/run-7/again")),
    ),
}

# A job names the run it is an attempt at; no adapter checks that the run exists,
# because SQLite enforces a foreign key only with a per-connection pragma, and PostgreSQL
# keeps the same contract.
RUN = "run-1"


def _naming(network: NetworkRef) -> RunFilter:
    return RunFilter(project=network.project, network=network.name, version_id=network.version_id)


def test_a_new_run_has_not_finished(run_store: RunStore) -> None:
    run = run_store.get(run_store.submit(REQUEST).run_id)

    assert run.finished_at is None


@pytest.mark.parametrize("asked", EVERY_KIND.values(), ids=EVERY_KIND.keys())
def test_a_run_records_the_input_and_the_target_it_was_given(
    run_store: RunStore, asked: RunRequest
) -> None:
    run = run_store.get(run_store.submit(asked).run_id)

    assert (run.input, run.target) == (asked.input, asked.target)


def test_a_run_records_what_the_solve_was_asked_to_do(run_store: RunStore) -> None:
    request = _request_for(BASELINE, {"solver": "highs", "threads": 4})

    run = run_store.get(run_store.submit(request).run_id)

    assert run.solve_params == {"solver": "highs", "threads": 4}


def test_a_run_records_the_method_it_was_asked_to_run(run_store: RunStore) -> None:
    run = run_store.get(run_store.submit(_request_for(BASELINE, method="plan")).run_id)

    assert run.method == "plan"


def test_a_listed_run_names_its_method(run_store: RunStore) -> None:
    run_store.submit(_request_for(BASELINE, method="plan"))

    assert [view.run.method for view in run_store.list()] == ["plan"]


def test_a_stored_version_input_at_no_version_is_refused(run_store: RunStore) -> None:
    """A run whose network names no version could never have its results tied back to
    the input they answer for."""
    with pytest.raises(UnpinnedNetworkError):
        run_store.submit(_request_for(NetworkRef(project="acme", name="baseline")))


def test_get_raises_for_an_unknown_run(run_store: RunStore) -> None:
    with pytest.raises(RunNotFoundError):
        run_store.get("nope")


def test_exists_answers_without_raising(run_store: RunStore) -> None:
    assert run_store.exists(run_store.submit(REQUEST).run_id)
    assert not run_store.exists("nope")


def test_a_submission_creates_the_first_attempt_at_the_run(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    assert [job.job_id for job in run_store.list_jobs(submission.run_id)] == [submission.job_id]


def test_a_submission_is_new(run_store: RunStore) -> None:
    assert run_store.submit(REQUEST).is_new is True


def test_listing_is_empty_for_a_fresh_store(run_store: RunStore) -> None:
    assert run_store.list() == []


def test_listing_is_most_recent_first(run_store: RunStore) -> None:
    created = [run_store.submit(REQUEST).run_id for _ in range(5)]

    assert [view.run.run_id for view in run_store.list()] == list(reversed(created))


def test_listing_by_network_returns_only_that_network_s_runs(run_store: RunStore) -> None:
    wanted = run_store.submit(_request_for(BASELINE)).run_id
    run_store.submit(_request_for(EXPANSION))
    run_store.submit(EVERY_KIND["handover into a handover"])

    assert [view.run.run_id for view in run_store.list(_naming(BASELINE))] == [wanted]


def test_listing_by_network_distinguishes_versions(run_store: RunStore) -> None:
    """Two solves of the same network at different versions answer for different
    inputs, so one must not be listed under the other."""
    wanted = run_store.submit(_request_for(BASELINE)).run_id
    run_store.submit(_request_for(BASELINE.model_copy(update={"version_id": "v2"})))

    assert [view.run.run_id for view in run_store.list(_naming(BASELINE))] == [wanted]


def test_listing_by_a_network_at_no_version_spans_every_version(run_store: RunStore) -> None:
    """A filter narrows by what it is given, unlike submit, which must record the one
    version a run's results answer for."""
    first = run_store.submit(_request_for(BASELINE)).run_id
    second = run_store.submit(_request_for(BASELINE.model_copy(update={"version_id": "v2"}))).run_id

    listed = run_store.list(RunFilter(project=BASELINE.project, network=BASELINE.name))

    assert {view.run.run_id for view in listed} == {first, second}


def test_a_page_of_runs_is_a_window_onto_the_newest_first_listing(run_store: RunStore) -> None:
    created = [run_store.submit(REQUEST).run_id for _ in range(5)]

    listed = run_store.list(offset=1, limit=2)

    assert [view.run.run_id for view in listed] == [created[3], created[2]]


def test_a_limit_past_the_runs_left_stops_at_the_last_run(run_store: RunStore) -> None:
    created = [run_store.submit(REQUEST).run_id for _ in range(3)]

    listed = run_store.list(offset=2, limit=5)

    assert [view.run.run_id for view in listed] == [created[0]]


def test_the_count_is_the_filtered_total_whatever_page_is_listed(run_store: RunStore) -> None:
    for _ in range(3):
        run_store.submit(_request_for(BASELINE))
    run_store.submit(_request_for(EXPANSION))

    page = run_store.list(_naming(BASELINE), offset=1, limit=1)

    assert len(page) == 1
    assert run_store.read_count(_naming(BASELINE)) == 3
    assert run_store.read_count() == 4


def _submit_at_created(run_store: RunStore, network: NetworkRef) -> tuple[str, datetime]:
    run_id = run_store.submit(_request_for(network)).run_id
    return run_id, run_store.get(run_id).created_at


def test_a_span_keeps_the_runs_under_its_names_submitted_before_its_bound(
    run_store: RunStore,
) -> None:
    # Arrange
    before, _ = _submit_at_created(run_store, BASELINE)
    _, bound = _submit_at_created(run_store, BASELINE)
    run_store.submit(_request_for(EXPANSION))
    span = RunNameSpan(project="acme", network="baseline", created_before=bound)

    # Act
    listed = run_store.list(RunFilter(spans=(span,)))

    # Assert
    assert [view.run.run_id for view in listed] == [before]


def test_a_span_leaves_out_the_runs_submitted_before_it_opens(run_store: RunStore) -> None:
    # Arrange
    run_store.submit(_request_for(BASELINE))
    after, opened = _submit_at_created(run_store, BASELINE)
    span = RunNameSpan(project="acme", network="baseline", created_from=opened)

    # Act
    listed = run_store.list(RunFilter(spans=(span,)))

    # Assert
    assert [view.run.run_id for view in listed] == [after]


def test_a_span_naming_no_network_keeps_every_network_of_the_project(
    run_store: RunStore,
) -> None:
    # Arrange
    first = run_store.submit(_request_for(BASELINE)).run_id
    second = run_store.submit(_request_for(EXPANSION)).run_id
    run_store.submit(_request_for(BASELINE.model_copy(update={"project": "zenith"})))

    # Act
    listed = run_store.list(RunFilter(spans=(RunNameSpan(project="acme"),)))

    # Assert
    assert {view.run.run_id for view in listed} == {first, second}


def test_spans_keep_the_runs_inside_any_one_of_them_and_the_count_agrees(
    run_store: RunStore,
) -> None:
    # Arrange
    renamed = BASELINE.model_copy(update={"name": "renamed"})
    first = run_store.submit(_request_for(BASELINE)).run_id
    second = run_store.submit(_request_for(renamed)).run_id
    run_store.submit(_request_for(EXPANSION))
    spans = (
        RunNameSpan(project="acme", network="baseline"),
        RunNameSpan(project="acme", network="renamed"),
    )

    # Act
    listed = run_store.list(RunFilter(spans=spans))
    counted = run_store.read_count(RunFilter(spans=spans))

    # Assert
    assert [view.run.run_id for view in listed] == [second, first]
    assert counted == 2


def test_in_flight_keeps_the_queued_and_running_runs_and_the_count_agrees(
    run_store: RunStore,
) -> None:
    # Arrange
    queued = run_store.submit(_request_for(BASELINE)).run_id
    running = run_store.submit(_request_for(EXPANSION))
    run_store.mark_running(running.job_id)
    ended = run_store.submit(_request_for(BASELINE)).job_id
    run_store.record_outcome(ended, Outcome.build_failure(FailureReason.SOLVER_ERROR))

    # Act
    listed = run_store.list(RunFilter(is_in_flight=True))
    counted = run_store.read_count(RunFilter(is_in_flight=True))

    # Assert
    assert [view.run.run_id for view in listed] == [running.run_id, queued]
    assert counted == 2


def test_in_flight_leaves_out_a_run_whose_older_job_is_live_and_latest_has_ended(
    run_store: RunStore,
) -> None:
    # Arrange
    submitted = run_store.submit(_request_for(BASELINE))
    retry = run_store.create_job(submitted.run_id)
    run_store.record_outcome(retry, Outcome.build_failure(FailureReason.SOLVER_ERROR))

    # Act
    listed = run_store.list(RunFilter(is_in_flight=True))
    counted = run_store.read_count(RunFilter(is_in_flight=True))

    # Assert
    assert listed == []
    assert counted == 0


_BASELINE_KEY = NetworkKey(project="acme", name="baseline")
_EXPANSION_KEY = NetworkKey(project="acme", name="expansion")


def test_the_latest_run_of_each_network_is_its_newest_inside_its_spans(
    run_store: RunStore,
) -> None:
    # Arrange
    run_store.submit(_request_for(BASELINE))
    newest = run_store.submit(_request_for(BASELINE)).run_id
    expansion = run_store.submit(_request_for(EXPANSION)).run_id

    # Act
    latest = run_store.read_latest_runs(
        {
            _BASELINE_KEY: (RunNameSpan(project="acme", network="baseline"),),
            _EXPANSION_KEY: (RunNameSpan(project="acme", network="expansion"),),
        }
    )

    # Assert
    assert {key: view.run.run_id for key, view in latest.items()} == {
        _BASELINE_KEY: newest,
        _EXPANSION_KEY: expansion,
    }


def test_the_latest_run_carries_the_status_of_its_newest_attempt(run_store: RunStore) -> None:
    # Arrange
    submitted = run_store.submit(_request_for(BASELINE))
    run_store.record_outcome(submitted.job_id, Outcome.build_failure(FailureReason.SOLVER_ERROR))
    retry = run_store.create_job(submitted.run_id)
    run_store.mark_running(retry)

    # Act
    latest = run_store.read_latest_runs(
        {_BASELINE_KEY: (RunNameSpan(project="acme", network="baseline"),)}
    )

    # Assert
    assert latest[_BASELINE_KEY].latest_attempt.status is JobStatus.RUNNING


def test_a_network_with_no_run_inside_its_spans_is_left_out(run_store: RunStore) -> None:
    # Arrange
    run_store.submit(_request_for(BASELINE))

    # Act
    latest = run_store.read_latest_runs(
        {
            _BASELINE_KEY: (RunNameSpan(project="acme", network="baseline"),),
            _EXPANSION_KEY: (RunNameSpan(project="acme", network="expansion"),),
            NetworkKey(project="acme", name="unspanned"): (),
        }
    )

    # Assert
    assert set(latest) == {_BASELINE_KEY}


def test_one_name_two_networks_held_in_turn_each_read_their_own_run(run_store: RunStore) -> None:
    """A rename frees a name, so the name alone cannot say which network a run belongs
    to; only the spans can."""
    # Arrange
    deleted = run_store.submit(_request_for(BASELINE)).run_id
    boundary = datetime.now(UTC)
    renamed = run_store.submit(_request_for(BASELINE)).run_id
    held_before = NetworkKey(project="acme", name="before")

    # Act
    latest = run_store.read_latest_runs(
        {
            held_before: (
                RunNameSpan(project="acme", network="baseline", created_before=boundary),
            ),
            _BASELINE_KEY: (
                RunNameSpan(project="acme", network="baseline", created_from=boundary),
            ),
        }
    )

    # Assert
    assert {key: view.run.run_id for key, view in latest.items()} == {
        held_before: deleted,
        _BASELINE_KEY: renamed,
    }


def test_more_networks_than_one_query_holds_each_read_their_own_run(
    run_store: RunStore,
) -> None:
    """The read is batched, so a page of networks is more than one query."""
    # Arrange
    names = [f"network-{place}" for place in range(SPANS_PER_QUERY + 1)]
    submitted = {
        name: run_store.submit(
            _request_for(NetworkRef(project="acme", name=name, version_id=VersionId("v1")))
        ).run_id
        for name in names
    }

    # Act
    latest = run_store.read_latest_runs(
        {
            NetworkKey(project="acme", name=name): (RunNameSpan(project="acme", network=name),)
            for name in names
        }
    )

    # Assert
    assert {key.name: view.run.run_id for key, view in latest.items()} == submitted


def test_a_network_whose_spans_fill_two_queries_reads_the_newest_run_of_them_all(
    run_store: RunStore,
) -> None:
    """A network renamed more often than one query holds spans is split across queries,
    and the newest run can be in either."""
    # Arrange
    older = run_store.submit(
        _request_for(NetworkRef(project="acme", name="stale", version_id=VersionId("v1")))
    ).run_id
    newer = run_store.submit(
        _request_for(NetworkRef(project="acme", name="fresh", version_id=VersionId("v1")))
    ).run_id
    unused = tuple(
        RunNameSpan(project="acme", network=f"unused-{place}")
        for place in range(SPANS_PER_QUERY - 1)
    )
    spans = (
        RunNameSpan(project="acme", network="fresh"),
        *unused,
        RunNameSpan(project="acme", network="stale"),
    )

    # Act
    latest = run_store.read_latest_runs({_BASELINE_KEY: spans})

    # Assert
    assert len(spans) > SPANS_PER_QUERY
    assert older != newer
    assert latest[_BASELINE_KEY].run.run_id == newer


def test_no_network_reads_no_run(run_store: RunStore) -> None:
    # Arrange
    run_store.submit(_request_for(BASELINE))

    # Act and assert
    assert run_store.read_latest_runs({}) == {}


def test_no_spans_keep_no_runs(run_store: RunStore) -> None:
    # Arrange
    run_store.submit(_request_for(BASELINE))

    # Act
    listed = run_store.list(RunFilter(spans=()))

    # Assert
    assert listed == []
    assert run_store.read_count(RunFilter(spans=())) == 0


def test_a_replayed_idempotency_key_returns_the_first_run(run_store: RunStore) -> None:
    request = _request_for(BASELINE)

    first = run_store.submit(request, idempotency_key="retry-me")
    second = run_store.submit(request, idempotency_key="retry-me")

    assert second.run_id == first.run_id


def test_a_replayed_idempotency_key_returns_the_first_attempt(run_store: RunStore) -> None:
    """The replayed job is what the caller dispatches, so it must be the one already
    recorded rather than a second attempt."""
    request = _request_for(BASELINE)

    first = run_store.submit(request, idempotency_key="retry-me")
    second = run_store.submit(request, idempotency_key="retry-me")

    assert second.job_id == first.job_id
    assert len(run_store.list_jobs(first.run_id)) == 1


def test_a_replayed_idempotency_key_does_not_create_a_second_run(run_store: RunStore) -> None:
    request = _request_for(BASELINE)

    run_store.submit(request, idempotency_key="retry-me")
    run_store.submit(request, idempotency_key="retry-me")

    assert len(run_store.list()) == 1


def test_an_idempotency_key_finds_the_run_that_claimed_it(run_store: RunStore) -> None:
    # Arrange
    submitted = run_store.submit(REQUEST, idempotency_key="retry-me")
    run_store.submit(REQUEST, idempotency_key="another")

    # Act
    found = run_store.find_run_by_idempotency_key("retry-me")

    # Assert
    assert found is not None
    assert found.run_id == submitted.run_id


def test_an_unclaimed_idempotency_key_finds_no_run(run_store: RunStore) -> None:
    run_store.submit(REQUEST)

    assert run_store.find_run_by_idempotency_key("never-claimed") is None


def test_a_nul_character_in_a_found_idempotency_key_is_refused(run_store: RunStore) -> None:
    with pytest.raises(NulCharacterError):
        run_store.find_run_by_idempotency_key("retry\x00me")


def test_a_first_claim_on_an_idempotency_key_is_new(run_store: RunStore) -> None:
    assert run_store.submit(REQUEST, idempotency_key="fresh").is_new is True


def test_a_replayed_claim_on_an_idempotency_key_is_not_new(run_store: RunStore) -> None:
    run_store.submit(REQUEST, idempotency_key="retry-me")

    assert run_store.submit(REQUEST, idempotency_key="retry-me").is_new is False


def test_submitting_without_an_idempotency_key_never_dedups(run_store: RunStore) -> None:
    assert run_store.submit(REQUEST).run_id != run_store.submit(REQUEST).run_id


def test_an_idempotency_key_replayed_for_another_network_raises(run_store: RunStore) -> None:
    run_store.submit(_request_for(BASELINE), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.submit(_request_for(EXPANSION), idempotency_key="retry-me")


def test_an_idempotency_key_replayed_for_other_solve_params_raises(run_store: RunStore) -> None:
    run_store.submit(_request_for(BASELINE, {"solver": "highs"}), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.submit(_request_for(BASELINE, {"solver": "gurobi"}), idempotency_key="retry-me")


def test_an_idempotency_key_replayed_for_another_method_raises(run_store: RunStore) -> None:
    run_store.submit(_request_for(BASELINE, method="optimize"), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.submit(_request_for(BASELINE, method="pf"), idempotency_key="retry-me")


@pytest.mark.parametrize("asked", EVERY_KIND.values(), ids=EVERY_KIND.keys())
def test_an_idempotency_key_replayed_for_the_same_input_and_target_returns_the_first_run(
    run_store: RunStore, asked: RunRequest
) -> None:
    first = run_store.submit(asked, idempotency_key="retry-me")

    assert run_store.submit(asked, idempotency_key="retry-me").run_id == first.run_id


def test_an_idempotency_key_replayed_for_another_target_raises(run_store: RunStore) -> None:
    run_store.submit(EVERY_KIND["handover into a new version"], idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.submit(EVERY_KIND["handover into a handover"], idempotency_key="retry-me")


def test_an_idempotency_key_replayed_for_another_handover_raises(run_store: RunStore) -> None:
    run_store.submit(EVERY_KIND["handover into a handover"], idempotency_key="retry-me")
    elsewhere = HandoverInput(
        framework="pypsa", keys=build_handover_keys("workflow-run/run-7/raise")
    )

    with pytest.raises(IdempotencyConflictError):
        run_store.submit(
            RunRequest(method="optimize", input=elsewhere, target=HANDOVER_TARGET),
            idempotency_key="retry-me",
        )


def test_concurrent_claims_on_one_idempotency_key_create_one_run(run_store: RunStore) -> None:
    """The unique index settles this, not a lock: a second writer's insert loses and
    is replayed onto the winner's run."""
    request = _request_for(BASELINE)
    start = threading.Barrier(8)

    def claim() -> str:
        start.wait()
        return run_store.submit(request, idempotency_key="retry-me").run_id

    with ThreadPoolExecutor(max_workers=8) as pool:
        run_ids = {future.result() for future in [pool.submit(claim) for _ in range(8)]}

    assert len(run_ids) == 1
    assert len(run_store.list()) == 1
    assert len(run_store.list_jobs()) == 1


def test_an_empty_idempotency_key_is_rejected(run_store: RunStore) -> None:
    with pytest.raises(ValueError):
        run_store.submit(REQUEST, idempotency_key="")


def test_a_new_job_starts_submitted(run_store: RunStore) -> None:
    job = run_store.get_job(run_store.create_job(RUN))

    assert job.status is JobStatus.SUBMITTED


def test_a_new_job_names_the_run_it_attempts(run_store: RunStore) -> None:
    assert run_store.get_job(run_store.create_job(RUN)).run_id == RUN


def test_mark_running_advances_a_live_job(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)

    run_store.mark_running(job_id)

    job = run_store.get_job(job_id)
    assert job.status is JobStatus.RUNNING


def test_a_redelivered_start_keeps_the_time_the_job_first_started(run_store: RunStore) -> None:
    # Arrange
    job_id = run_store.create_job(RUN)
    run_store.mark_running(job_id)
    started_at = run_store.get_job(job_id).started_at

    # Act
    run_store.mark_running(job_id)

    # Assert
    assert started_at is not None
    assert run_store.get_job(job_id).started_at == started_at


def test_get_job_raises_for_an_unknown_job(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.get_job("nope")


def test_has_job_answers_without_raising(run_store: RunStore) -> None:
    assert run_store.has_job(run_store.create_job(RUN))
    assert not run_store.has_job("nope")


def test_the_job_listing_is_empty_for_a_fresh_store(run_store: RunStore) -> None:
    assert run_store.list_jobs() == []


def test_the_job_listing_returns_every_created_job(run_store: RunStore) -> None:
    first = run_store.create_job(RUN)
    second = run_store.create_job(RUN)

    assert {job.job_id for job in run_store.list_jobs()} == {first, second}


def test_listing_by_run_returns_only_that_run_s_attempts(run_store: RunStore) -> None:
    retried = [run_store.create_job(RUN), run_store.create_job(RUN)]
    run_store.create_job("run-2")

    assert [job.job_id for job in run_store.list_jobs(RUN)] == retried


def test_the_job_listing_is_ordered_by_creation(run_store: RunStore) -> None:
    created = [run_store.create_job(RUN) for _ in range(5)]

    assert [job.job_id for job in run_store.list_jobs()] == created


def test_a_retry_of_a_run_is_a_second_job(run_store: RunStore) -> None:
    """Deduplicating a resubmission is the submission's job; this one never collapses
    two attempts at the same solve."""
    assert run_store.create_job(RUN) != run_store.create_job(RUN)


def test_the_latest_job_is_the_run_s_only_attempt(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    assert run_store.get_latest_job(submission.run_id).job_id == submission.job_id


def test_the_latest_job_is_the_most_recent_attempt(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)
    run_store.create_job(submission.run_id)
    retried = run_store.create_job(submission.run_id)

    assert run_store.get_latest_job(submission.run_id).job_id == retried


def test_the_latest_job_of_an_unknown_run_raises(run_store: RunStore) -> None:
    with pytest.raises(RunNotFoundError):
        run_store.get_latest_job("nope")


def test_a_listed_run_carries_its_only_attempt(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    assert [view.latest_attempt.job_id for view in run_store.list()] == [submission.job_id]


def test_a_listed_run_carries_its_most_recent_attempt(run_store: RunStore) -> None:
    """A retry is what reports the run's state, so a listing that answered the first
    attempt would report a run as failed after its retry succeeded."""
    submission = run_store.submit(REQUEST)
    retried = run_store.create_job(submission.run_id)

    assert [view.latest_attempt.job_id for view in run_store.list()] == [retried]


def test_a_viewed_run_carries_its_own_most_recent_attempt(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(_request_for(BASELINE))
    retried = run_store.create_job(submission.run_id)
    run_store.submit(_request_for(EXPANSION))

    # Act
    view = run_store.get_view(submission.run_id)

    # Assert
    assert (view.run.run_id, view.latest_attempt.job_id) == (submission.run_id, retried)


def test_viewing_an_unknown_run_raises(run_store: RunStore) -> None:
    with pytest.raises(RunNotFoundError):
        run_store.get_view("nope")


def test_mark_running_on_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.mark_running("nope")


def test_record_outcome_on_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.record_outcome("nope", Outcome.build_success())


def test_a_late_mark_running_does_not_resurrect_a_succeeded_job(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.record_outcome(job_id, Outcome.build_success())

    assert run_store.mark_running(job_id) is JobStatus.SUCCEEDED

    job = run_store.get_job(job_id)
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.is_success


def test_mark_running_returns_running_when_applied(run_store: RunStore) -> None:
    assert run_store.mark_running(run_store.create_job(RUN)) is JobStatus.RUNNING


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write(
    run_store: RunStore,
) -> None:
    job_id = run_store.create_job(RUN)
    run_store.record_outcome(job_id, Outcome.build_success())

    run_store.mark_running(job_id)
    assert run_store.record_outcome(job_id, Outcome.build_failure(FailureReason.INFEASIBLE)) is (
        RecordResult.CONFLICT
    )

    job = run_store.get_job(job_id)
    assert job.status is JobStatus.SUCCEEDED


def test_a_storage_failure_is_no_more_replaceable_than_any_other(
    run_store: RunStore,
) -> None:
    job_id = run_store.create_job(RUN)
    run_store.record_outcome(job_id, Outcome.build_failure(FailureReason.STORAGE_ERROR))

    assert run_store.record_outcome(job_id, Outcome.build_success()) is RecordResult.CONFLICT

    assert run_store.get_job(job_id).status is JobStatus.FAILED


def test_a_conflicting_terminal_write_is_refused_and_logged(
    run_store: RunStore, caplog: pytest.LogCaptureFixture
) -> None:
    job_id = run_store.create_job(RUN)

    run_store.record_outcome(job_id, Outcome.build_success())
    with caplog.at_level(logging.ERROR):
        result = run_store.record_outcome(job_id, Outcome.build_failure(FailureReason.TIMED_OUT))

    assert result is RecordResult.CONFLICT
    assert any("conflicting outcome" in record.message for record in caplog.records)

    job = run_store.get_job(job_id)
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.is_success


def test_a_redelivered_terminal_write_of_the_same_status_is_a_duplicate(
    run_store: RunStore,
) -> None:
    job_id = run_store.create_job(RUN)
    first = Outcome.build_failure(FailureReason.TIMED_OUT, detail="the first detail")
    second = Outcome.build_failure(FailureReason.TIMED_OUT, detail="the second detail")

    assert run_store.record_outcome(job_id, first) is RecordResult.APPLIED
    assert run_store.record_outcome(job_id, second) is RecordResult.DUPLICATE

    job = run_store.get_job(job_id)
    assert job.outcome is not None
    assert job.outcome.detail == "the first detail"


def test_the_run_outlives_a_terminal_write(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)

    run_store.record_outcome(job_id, Outcome.build_success())

    assert run_store.get_job(job_id).run_id == RUN


def test_a_successful_attempt_finishes_its_run(run_store: RunStore) -> None:
    """The stamp and the outcome are one write, so a run whose results are stored can
    never read as unfinished."""
    submission = run_store.submit(REQUEST)

    run_store.record_outcome(submission.job_id, Outcome.build_success())

    assert run_store.get(submission.run_id).finished_at is not None


def test_a_failed_attempt_leaves_its_run_unfinished(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    run_store.record_outcome(submission.job_id, Outcome.build_failure(FailureReason.INFEASIBLE))

    assert run_store.get(submission.run_id).finished_at is None


def test_a_run_keeps_the_time_its_first_success_stamped(run_store: RunStore) -> None:
    """A redelivered completion must not move the time the results became readable."""
    submission = run_store.submit(REQUEST)
    run_store.record_outcome(submission.job_id, Outcome.build_success())
    finished_at = run_store.get(submission.run_id).finished_at

    retry = run_store.create_job(submission.run_id)
    run_store.record_outcome(retry, Outcome.build_success())

    assert run_store.get(submission.run_id).finished_at == finished_at


def test_a_new_run_names_no_output_version(run_store: RunStore) -> None:
    run = run_store.get(run_store.submit(_request_for(BASELINE)).run_id)

    assert run.output_version_id is None


def test_a_successful_outcome_names_the_version_it_authored(run_store: RunStore) -> None:
    submission = run_store.submit(_request_for(BASELINE))

    run_store.record_outcome(
        submission.job_id, Outcome.build_success(), output_version_id=VersionId("v4")
    )

    run = run_store.get(submission.run_id)
    assert run.output_version_id == VersionId("v4")
    assert run.finished_at is not None


def test_a_failed_outcome_still_names_the_version_carrying_its_status(
    run_store: RunStore,
) -> None:
    # A failure writes a version too, so the status has somewhere to land, and
    # finished_at stays None because only a success stamps it.
    submission = run_store.submit(_request_for(BASELINE))

    run_store.record_outcome(
        submission.job_id,
        Outcome.build_failure(FailureReason.INFEASIBLE),
        output_version_id=VersionId("v4"),
    )

    run = run_store.get(submission.run_id)
    assert run.output_version_id == VersionId("v4")
    assert run.finished_at is None


def test_a_failed_outcome_keeps_no_measurements(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(_request_for(BASELINE))

    # Act
    run_store.record_outcome(
        submission.job_id,
        Outcome.build_failure(FailureReason.INFEASIBLE),
        output_version_id=VersionId("v4"),
        measurements=RunMeasurements(objective=1500.0, solve_seconds=2.5),
    )

    # Assert
    run = run_store.get(submission.run_id)
    assert (run.objective, run.solve_seconds) == (None, None)


_NOT_CONVERGED = RunWarning(
    type="pf-not-converged",
    detail="The power flow did not converge at 1 timestep: t1.",
)


def test_a_successful_outcome_s_warnings_are_kept_on_the_attempt_and_the_run(
    run_store: RunStore,
) -> None:
    # Arrange
    submission = run_store.submit(_request_for(BASELINE))

    # Act
    run_store.record_outcome(
        submission.job_id,
        Outcome.build_success(warnings=(_NOT_CONVERGED,)),
        output_version_id=VersionId("v4"),
    )

    # Assert
    outcome = run_store.get_job(submission.job_id).outcome
    assert outcome is not None
    assert outcome.warnings == (_NOT_CONVERGED,)
    assert run_store.get(submission.run_id).warnings == (_NOT_CONVERGED,)
    (view,) = run_store.list()
    assert view.run.warnings == (_NOT_CONVERGED,)


def test_a_failed_outcome_keeps_no_warnings_on_the_run(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(_request_for(BASELINE))
    failure = Outcome.build_failure(FailureReason.SOLVER_ERROR)

    # Act
    run_store.record_outcome(
        submission.job_id, failure.model_copy(update={"warnings": (_NOT_CONVERGED,)})
    )

    # Assert
    assert run_store.get(submission.run_id).warnings == ()


def test_a_run_that_authored_nothing_keeps_no_output_version(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    run_store.record_outcome(submission.job_id, Outcome.build_success())

    assert run_store.get(submission.run_id).output_version_id is None


def test_an_attempt_that_authored_nothing_drops_the_earlier_attempts_version(
    run_store: RunStore,
) -> None:
    """The failed attempt's version carries no results. Leaving it named would report
    that empty version as the successful run's results."""
    submission = run_store.submit(_request_for(BASELINE))
    run_store.record_outcome(
        submission.job_id,
        Outcome.build_failure(FailureReason.INFEASIBLE),
        output_version_id=VersionId("v_fail"),
    )

    retry = run_store.create_job(submission.run_id)
    run_store.record_outcome(retry, Outcome.build_success())

    assert run_store.get(submission.run_id).output_version_id is None


_AT = datetime(2026, 10, 9, 12, 0, tzinfo=UTC)


def _build_lines(*texts: str, source: str = LogSource.SOLVER) -> list[LogLine]:
    return [LogLine(at=_AT, source=source, text=text) for text in texts]


def _read_texts(log: RunLog) -> list[str]:
    return [line.text for line in log.lines]


def test_a_logged_line_keeps_its_time_source_and_text(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)

    # Act
    run_store.append_log(
        submission.job_id, 1, _build_lines("Solve problem using Highs", source="linopy")
    )

    # Assert
    [line] = run_store.read_log(submission.run_id, limit=10).lines
    assert (line.at, line.source, line.text) == (_AT, "linopy", "Solve problem using Highs")


def test_a_cursor_read_returns_only_newer_lines_in_order(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("one", "two"))
    cursor = run_store.read_log(submission.run_id, limit=10).lines[-1].seq
    run_store.append_log(submission.job_id, 1, _build_lines("three", "four", "five"))

    # Act
    log = run_store.read_log(submission.run_id, after=cursor, limit=2)

    # Assert
    assert _read_texts(log) == ["three", "four"]


def test_a_read_without_a_cursor_answers_the_last_lines(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("one", "two", "three", "four"))

    # Act
    log = run_store.read_log(submission.run_id, limit=2)

    # Assert
    assert _read_texts(log) == ["three", "four"]


# asyncpg takes at most 32,767 parameters in one statement, and a line takes seven.
_LINES_PAST_THE_PARAMETER_LIMIT = 5_000


def test_one_batch_past_the_driver_s_parameter_limit_keeps_its_last_line(
    run_store: RunStore,
) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    texts = [f"line {number}" for number in range(_LINES_PAST_THE_PARAMETER_LIMIT)]

    # Act
    run_store.append_log(submission.job_id, 1, _build_lines(*texts))

    # Assert
    assert _read_texts(run_store.read_log(submission.run_id, limit=1)) == [texts[-1]]


def test_a_read_is_of_the_attempt_that_wrote_last(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    retry = run_store.create_job(submission.run_id)
    run_store.append_log(submission.job_id, 1, _build_lines("first job"))
    run_store.append_log(retry, 1, _build_lines("retry, first attempt"))
    run_store.append_log(retry, 2, _build_lines("retry, second attempt"))

    # Act
    log = run_store.read_log(submission.run_id, limit=10)

    # Assert
    assert log.attempt == JobAttempt(job_id=retry, attempt=2)
    assert _read_texts(log) == ["retry, second attempt"]


def test_a_read_naming_an_attempt_reads_that_attempt_only(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("first attempt"))
    run_store.append_log(submission.job_id, 2, _build_lines("second attempt"))
    first = JobAttempt(job_id=submission.job_id, attempt=1)

    # Act
    log = run_store.read_log(submission.run_id, limit=10, attempt=first)

    # Assert
    assert (log.attempt, _read_texts(log)) == (first, ["first attempt"])


def test_a_read_naming_another_run_s_attempt_reads_no_line(run_store: RunStore) -> None:
    # Arrange
    ours = run_store.submit(REQUEST)
    theirs = run_store.submit(REQUEST)
    run_store.append_log(theirs.job_id, 1, _build_lines("theirs"))

    # Act
    log = run_store.read_log(
        ours.run_id, limit=10, attempt=JobAttempt(job_id=theirs.job_id, attempt=1)
    )

    # Assert
    assert log.lines == []


def test_a_run_that_has_logged_nothing_reads_no_attempt(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    assert run_store.read_log(submission.run_id, limit=10) == RunLog(attempt=None, lines=[])


def test_reading_the_log_of_an_unknown_run_raises(run_store: RunStore) -> None:
    with pytest.raises(RunNotFoundError):
        run_store.read_log("no-such-run", limit=10)


def test_appending_to_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.append_log("no-such-job", 1, _build_lines("lost"))


@pytest.mark.parametrize(
    "outcome", [Outcome.build_success(), Outcome.build_failure(FailureReason.INFEASIBLE)]
)
def test_appending_to_a_finished_job_writes_nothing(run_store: RunStore, outcome: Outcome) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("before the end"))
    run_store.record_outcome(submission.job_id, outcome)

    # Act
    run_store.append_log(submission.job_id, 1, _build_lines("after the end"))

    # Assert
    assert _read_texts(run_store.read_log(submission.run_id, limit=10)) == ["before the end"]


def test_appending_to_a_cancelled_job_writes_nothing(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("before the cancel"))
    run_store.mark_cancelled(submission.job_id)

    # Act
    run_store.append_log(submission.job_id, 1, _build_lines("after the cancel"))

    # Assert
    assert _read_texts(run_store.read_log(submission.run_id, limit=10)) == ["before the cancel"]


def test_restarting_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.restart_log("no-such-job", 1)


def test_the_cap_keeps_the_head_and_the_tail(capped_run_store: RunStore) -> None:
    # Arrange
    submission = capped_run_store.submit(REQUEST)
    texts = [f"line {number}" for number in range(1, 11)]

    # Act
    capped_run_store.append_log(submission.job_id, 1, _build_lines(*texts))

    # Assert
    log = capped_run_store.read_log(submission.run_id, limit=100)
    head, marker, tail = log.lines[:2], log.lines[2], log.lines[3:]
    assert [line.text for line in head] == ["line 1", "line 2"]
    assert [line.text for line in tail] == ["line 8", "line 9", "line 10"]
    assert marker.source == LogSource.CONDUCTOR
    assert "5 lines dropped" in marker.text


def test_the_cap_counts_the_lines_every_append_dropped(capped_run_store: RunStore) -> None:
    # Arrange
    submission = capped_run_store.submit(REQUEST)

    # Act
    for number in range(1, 11):
        capped_run_store.append_log(submission.job_id, 1, _build_lines(f"line {number}"))

    # Assert
    log = capped_run_store.read_log(submission.run_id, limit=100)
    assert _read_texts(log)[:2] + _read_texts(log)[3:] == [
        "line 1",
        "line 2",
        "line 8",
        "line 9",
        "line 10",
    ]
    assert "5 lines dropped" in log.lines[2].text


def test_the_cap_applies_to_each_attempt_alone(capped_run_store: RunStore) -> None:
    # Arrange
    submission = capped_run_store.submit(REQUEST)
    capped_run_store.append_log(submission.job_id, 1, _build_lines("a", "b", "c", "d"))
    first = JobAttempt(job_id=submission.job_id, attempt=1)

    # Act
    capped_run_store.append_log(submission.job_id, 2, _build_lines("e", "f", "g", "h"))

    # Assert
    log = capped_run_store.read_log(submission.run_id, limit=100, attempt=first)
    assert _read_texts(log) == ["a", "b", "c", "d"]


def test_a_restart_clears_one_attempt_only(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    retry = run_store.create_job(submission.run_id)
    run_store.append_log(submission.job_id, 1, _build_lines("partial"))
    run_store.append_log(submission.job_id, 2, _build_lines("second attempt"))
    run_store.append_log(retry, 1, _build_lines("another job"))

    # Act
    run_store.restart_log(submission.job_id, 1)

    # Assert
    def read(job_id: str, attempt: int) -> RunLog:
        return run_store.read_log(
            submission.run_id, limit=10, attempt=JobAttempt(job_id=job_id, attempt=attempt)
        )

    [marker] = read(submission.job_id, 1).lines
    assert marker.source == LogSource.CONDUCTOR
    assert _read_texts(read(submission.job_id, 2)) == ["second attempt"]
    assert _read_texts(read(retry, 1)) == ["another job"]


def test_restarting_an_attempt_that_logged_nothing_writes_nothing(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)

    # Act
    run_store.restart_log(submission.job_id, 1)

    # Assert
    assert run_store.read_log(submission.run_id, limit=10).lines == []


def test_a_line_written_after_a_restart_is_past_every_earlier_cursor(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    run_store.append_log(submission.job_id, 1, _build_lines("one", "two", "three"))
    cursor = run_store.read_log(submission.run_id, limit=10).lines[-1].seq
    run_store.restart_log(submission.job_id, 1)

    # Act
    run_store.append_log(submission.job_id, 1, _build_lines("again"))

    # Assert
    log = run_store.read_log(submission.run_id, after=cursor, limit=10)
    assert _read_texts(log)[-1] == "again"


def test_each_restart_of_an_attempt_raises_its_count_by_one(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)
    retry = run_store.create_job(submission.run_id)
    run_store.append_log(submission.job_id, 1, _build_lines("one"))
    run_store.append_log(retry, 1, _build_lines("other job"))
    first = run_store.read_log(
        submission.run_id, limit=10, attempt=JobAttempt(submission.job_id, 1)
    )

    # Act
    run_store.restart_log(submission.job_id, 1)
    run_store.append_log(submission.job_id, 1, _build_lines("two"))
    run_store.restart_log(submission.job_id, 1)

    # Assert
    def restarts(job_id: str) -> int:
        log = run_store.read_log(submission.run_id, limit=10, attempt=JobAttempt(job_id, 1))
        assert log.attempt is not None
        return log.attempt.restart

    assert first.attempt is not None
    assert first.attempt.restart == 0
    assert restarts(submission.job_id) == 2
    assert restarts(retry) == 0


def test_a_restart_that_drops_nothing_is_not_counted(run_store: RunStore) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)

    # Act
    run_store.restart_log(submission.job_id, 1)
    run_store.append_log(submission.job_id, 1, _build_lines("one"))

    # Assert
    log = run_store.read_log(submission.run_id, limit=10)
    assert log.attempt == JobAttempt(submission.job_id, 1, restart=0)


def test_solve_params_holding_the_nul_character_read_back_as_sent(run_store: RunStore) -> None:
    # Arrange
    request = _request_for(BASELINE, {"label": "a\x00b", "solver_options": {"k\x00": 1}})

    # Act
    submission = run_store.submit(request)

    # Assert
    assert run_store.get(submission.run_id).solve_params == request.solve_params


def test_an_idempotency_key_holding_the_nul_character_is_refused(run_store: RunStore) -> None:
    # Act
    with pytest.raises(NulCharacterError):
        run_store.submit(REQUEST, idempotency_key="retry\x00")

    # Assert
    assert run_store.read_count(RunFilter()) == 0


def test_a_logged_line_holding_the_nul_character_keeps_its_other_characters(
    run_store: RunStore,
) -> None:
    # Arrange
    submission = run_store.submit(REQUEST)

    # Act
    lines = _build_lines("iteration\x0012", "next", source="sun\x00lib")
    run_store.append_log(submission.job_id, 1, lines)

    # Assert
    log = run_store.read_log(submission.run_id, limit=10)
    assert _read_texts(log) == ["iteration�12", "next"]
    assert {line.source for line in log.lines} == {"sun�lib"}


def test_a_cancel_of_a_live_job_is_applied(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_running(job_id)

    status = run_store.mark_cancelled(job_id)

    job = run_store.get_job(job_id)
    assert (status, job.status, job.outcome) == (
        JobStatus.CANCELLED,
        JobStatus.CANCELLED,
        Outcome.build_cancelled(),
    )
    assert job.finished_at is not None


def test_a_cancelled_attempt_leaves_its_run_unfinished(run_store: RunStore) -> None:
    submission = run_store.submit(REQUEST)

    run_store.mark_cancelled(submission.job_id)

    assert run_store.get(submission.run_id).finished_at is None


def test_a_second_cancel_answers_cancelled(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_cancelled(job_id)

    assert run_store.mark_cancelled(job_id) is JobStatus.CANCELLED


@pytest.mark.parametrize(
    "outcome", [Outcome.build_success(), Outcome.build_failure(FailureReason.INFEASIBLE)]
)
def test_a_cancel_of_a_finished_job_is_refused(run_store: RunStore, outcome: Outcome) -> None:
    job_id = run_store.create_job(RUN)
    run_store.record_outcome(job_id, outcome)

    assert run_store.mark_cancelled(job_id) is outcome.status
    assert run_store.get_job(job_id).outcome == outcome


def test_a_cancel_of_a_job_that_began_to_publish_is_refused(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_running(job_id)
    run_store.mark_publishing(job_id)

    assert run_store.mark_cancelled(job_id) is JobStatus.RUNNING
    assert run_store.get_job(job_id).outcome is None


def test_a_job_that_began_to_publish_still_takes_its_own_outcome(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_publishing(job_id)

    assert run_store.record_outcome(job_id, Outcome.build_success()) is RecordResult.APPLIED


@pytest.mark.parametrize(
    "outcome", [Outcome.build_success(), Outcome.build_failure(FailureReason.RETRIES_EXHAUSTED)]
)
def test_an_outcome_after_a_cancel_is_dropped_without_a_conflict(
    run_store: RunStore, caplog: pytest.LogCaptureFixture, outcome: Outcome
) -> None:
    # Arrange
    job_id = run_store.create_job(RUN)
    run_store.mark_cancelled(job_id)

    # Act
    with caplog.at_level(logging.ERROR):
        result = run_store.record_outcome(job_id, outcome)

    # Assert
    assert (result, run_store.get_job(job_id).status) == (
        RecordResult.CANCELLED,
        JobStatus.CANCELLED,
    )
    assert not [record for record in caplog.records if record.levelno >= logging.ERROR]


def test_mark_publishing_answers_the_status_of_a_live_job(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_running(job_id)

    assert run_store.mark_publishing(job_id) is JobStatus.RUNNING


def test_mark_publishing_answers_cancelled_for_a_cancelled_job(run_store: RunStore) -> None:
    job_id = run_store.create_job(RUN)
    run_store.mark_cancelled(job_id)

    assert run_store.mark_publishing(job_id) is JobStatus.CANCELLED


def test_mark_publishing_on_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.mark_publishing("no-such-job")


def test_mark_cancelled_on_an_unknown_job_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownJobError):
        run_store.mark_cancelled("no-such-job")
