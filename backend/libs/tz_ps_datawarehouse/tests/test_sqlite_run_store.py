"""SqliteRunStore specifics: what survives reopening the database file.

The portable behaviour lives in test_run_store_contract.py.
"""

from __future__ import annotations

from tz_ps_datawarehouse import RunRequest
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import NetworkRef, VersionId

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))


def test_a_run_survives_reopening_the_database(database_url: str) -> None:
    request = RunRequest(network=BASELINE, solve_params={"solver": "highs"})
    run_id = SqliteRunStore(database_url).create(request).run_id

    run = SqliteRunStore(database_url).get(run_id)

    assert run.network == BASELINE
    assert run.solve_params == {"solver": "highs"}


def test_a_finished_stamp_survives_reopening(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    run_id = store.create(RunRequest()).run_id
    store.finish(run_id)

    assert SqliteRunStore(database_url).get(run_id).finished_at is not None


def test_an_idempotency_claim_survives_reopening(database_url: str) -> None:
    request = RunRequest(network=BASELINE)
    first = SqliteRunStore(database_url).create(request, idempotency_key="retry-me")

    replayed = SqliteRunStore(database_url).create(request, idempotency_key="retry-me")

    assert replayed.run_id == first.run_id
    assert replayed.is_new is False


def test_runs_and_jobs_share_one_database(database_url: str) -> None:
    """Both stores migrate the same file to head at construction, in either order."""
    run_id = SqliteRunStore(database_url).create(RunRequest()).run_id
    job_store = SqliteJobStore(database_url)

    job_id = job_store.create(run_id)

    assert job_store.get(job_id).run_id == run_id
