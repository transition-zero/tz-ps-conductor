"""The ambient composition for the solve seam (the composition root).

One job store and one result store, owned here and shared by everyone: solve()
creates jobs in them, the in-process solver completes against them, and (later)
inbound event adapters update them. Making them ambient — rather than passing a
store through ``submit`` — is what lets a fire-and-forget submit stay decoupled
from an out-of-band completion that may arrive from another process hours later.

``update_job_status`` is the single completion handler. The in-process local
solver calls it directly; an inbound event adapter (webhook / queue / bridge)
deserializes its event into ``(job_id, outcome)`` and calls the *same* handler.
The status-update logic therefore lives in exactly one place, never duplicated
per transport.

Defaults are in-memory. ``configure`` swaps them — a DB-backed store in a hosted
service, or a fresh pair per test. The accessors are late-bound (they read the
current module globals), so a ``configure`` after import is picked up by solvers
that were registered at import time.
"""

from __future__ import annotations

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.domain.types import JobId, Outcome
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore

_job_store: JobStore = InMemoryJobStore()
_result_store: ResultStore = InMemoryResultStore()


def configure(
    *,
    job_store: JobStore | None = None,
    result_store: ResultStore | None = None,
) -> None:
    """Replace the ambient stores. Pass only the ones you want to change."""
    global _job_store, _result_store
    if job_store is not None:
        _job_store = job_store
    if result_store is not None:
        _result_store = result_store


def job_store() -> JobStore:
    """The ambient job store."""
    return _job_store


def result_store() -> ResultStore:
    """The ambient result store — where solvers stash artifacts and mint refs."""
    return _result_store


def mark_running(job_id: JobId) -> None:
    """Advance a job to RUNNING against the ambient job store.

    The in-progress counterpart to ``update_job_status``: a solver calls it
    when it actually starts work (which, once submit is non-blocking, is after
    submit has already returned). Raises ``UnknownJobError`` for an unknown id.
    """
    _job_store.mark_running(job_id)


def update_job_status(job_id: JobId, outcome: Outcome) -> None:
    """Record a job's outcome against the ambient job store.

    The single completion handler. Called directly by the in-process solver and
    by inbound event adapters alike. Idempotent (first terminal outcome wins);
    raises ``UnknownJobError`` for an unknown id.
    """
    complete_job(_job_store, job_id, outcome)


def complete_job(store: JobStore, job_id: JobId, outcome: Outcome) -> None:
    """Record a job's outcome against a *specific* store.

    The store-explicit form behind ``update_job_status`` (which binds the ambient
    store). Idempotent on redelivery; raises ``UnknownJobError`` for an unknown id.
    """
    store.record_outcome(job_id, outcome)
