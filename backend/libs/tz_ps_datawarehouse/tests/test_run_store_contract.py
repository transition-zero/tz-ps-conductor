"""The RunStore contract, exercised against every adapter that claims it.

A new backend joins via the `run_store` fixture's params, not by copying assertions.
"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from tz_ps_datawarehouse import (
    IdempotencyConflictError,
    RunRequest,
    RunStore,
    UnknownRunError,
)
from tz_ps_models import NetworkRef, RunId, UnpinnedNetworkError, VersionId

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
EXPANSION = NetworkRef(project="acme", name="expansion", version_id=VersionId("v1"))


def test_a_new_run_has_not_finished(run_store: RunStore) -> None:
    run = run_store.get(run_store.create(RunRequest()).run_id)

    assert run.finished_at is None


def test_a_run_records_the_network_it_solves(run_store: RunStore) -> None:
    run = run_store.get(run_store.create(RunRequest(network=BASELINE)).run_id)

    assert run.network == BASELINE


def test_a_run_records_what_the_solve_was_asked_to_do(run_store: RunStore) -> None:
    request = RunRequest(solve_params={"solver": "highs", "threads": 4})

    run = run_store.get(run_store.create(request).run_id)

    assert run.solve_params == {"solver": "highs", "threads": 4}


def test_a_run_from_an_unsaved_model_has_no_network(run_store: RunStore) -> None:
    assert run_store.get(run_store.create(RunRequest()).run_id).network is None


def test_a_network_at_no_version_is_refused(run_store: RunStore) -> None:
    """A run whose network names no version could never have its results tied back to
    the input they answer for."""
    with pytest.raises(UnpinnedNetworkError):
        run_store.create(RunRequest(network=NetworkRef(project="acme", name="baseline")))


def test_get_raises_for_an_unknown_run(run_store: RunStore) -> None:
    with pytest.raises(UnknownRunError):
        run_store.get(RunId("nope"))


def test_exists_answers_without_raising(run_store: RunStore) -> None:
    assert run_store.exists(run_store.create(RunRequest()).run_id)
    assert not run_store.exists(RunId("nope"))


def test_finishing_a_run_stamps_it(run_store: RunStore) -> None:
    run_id = run_store.create(RunRequest()).run_id

    run_store.finish(run_id)

    assert run_store.get(run_id).finished_at is not None


def test_finishing_an_unknown_run_raises(run_store: RunStore) -> None:
    with pytest.raises(UnknownRunError):
        run_store.finish(RunId("nope"))


def test_listing_is_empty_for_a_fresh_store(run_store: RunStore) -> None:
    assert run_store.list() == []


def test_listing_is_most_recent_first(run_store: RunStore) -> None:
    created = [run_store.create(RunRequest()).run_id for _ in range(5)]

    assert [run.run_id for run in run_store.list()] == list(reversed(created))


def test_listing_by_network_returns_only_that_network_s_runs(run_store: RunStore) -> None:
    wanted = run_store.create(RunRequest(network=BASELINE)).run_id
    run_store.create(RunRequest(network=EXPANSION))
    run_store.create(RunRequest())

    assert [run.run_id for run in run_store.list(BASELINE)] == [wanted]


def test_listing_by_network_distinguishes_versions(run_store: RunStore) -> None:
    """Two solves of the same network at different versions answer for different
    inputs, so one must not be listed under the other."""
    wanted = run_store.create(RunRequest(network=BASELINE)).run_id
    run_store.create(RunRequest(network=BASELINE.model_copy(update={"version_id": "v2"})))

    assert [run.run_id for run in run_store.list(BASELINE)] == [wanted]


def test_a_replayed_idempotency_key_returns_the_first_run(run_store: RunStore) -> None:
    request = RunRequest(network=BASELINE)

    first = run_store.create(request, idempotency_key="retry-me")
    second = run_store.create(request, idempotency_key="retry-me")

    assert second.run_id == first.run_id


def test_a_replayed_idempotency_key_does_not_create_a_second_run(run_store: RunStore) -> None:
    request = RunRequest(network=BASELINE)

    run_store.create(request, idempotency_key="retry-me")
    run_store.create(request, idempotency_key="retry-me")

    assert len(run_store.list()) == 1


def test_a_first_claim_on_an_idempotency_key_is_new(run_store: RunStore) -> None:
    assert run_store.create(RunRequest(), idempotency_key="fresh").is_new is True


def test_a_replayed_claim_on_an_idempotency_key_is_not_new(run_store: RunStore) -> None:
    run_store.create(RunRequest(), idempotency_key="retry-me")

    assert run_store.create(RunRequest(), idempotency_key="retry-me").is_new is False


def test_creating_without_an_idempotency_key_never_dedups(run_store: RunStore) -> None:
    assert run_store.create(RunRequest()).run_id != run_store.create(RunRequest()).run_id


def test_an_idempotency_key_replayed_for_another_network_raises(run_store: RunStore) -> None:
    run_store.create(RunRequest(network=BASELINE), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.create(RunRequest(network=EXPANSION), idempotency_key="retry-me")


def test_an_idempotency_key_replayed_for_other_solve_params_raises(run_store: RunStore) -> None:
    run_store.create(RunRequest(solve_params={"solver": "highs"}), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        run_store.create(RunRequest(solve_params={"solver": "gurobi"}), idempotency_key="retry-me")


def test_concurrent_claims_on_one_idempotency_key_create_one_run(run_store: RunStore) -> None:
    """The unique index settles this, not a lock: a second writer's insert loses and
    is replayed onto the winner's run."""
    request = RunRequest(network=BASELINE)
    start = threading.Barrier(8)

    def claim() -> RunId:
        start.wait()
        return run_store.create(request, idempotency_key="retry-me").run_id

    with ThreadPoolExecutor(max_workers=8) as pool:
        run_ids = {future.result() for future in [pool.submit(claim) for _ in range(8)]}

    assert len(run_ids) == 1
    assert len(run_store.list()) == 1


def test_an_empty_idempotency_key_is_rejected(run_store: RunStore) -> None:
    with pytest.raises(ValueError):
        run_store.create(RunRequest(), idempotency_key="")
