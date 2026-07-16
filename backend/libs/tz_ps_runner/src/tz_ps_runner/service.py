"""The ambient composition root: one job store, one result store, shared by all.

They are ambient (not passed through ``submit``) so a fire-and-forget submit
stays decoupled from an out-of-band completion arriving later. ``update_job_status``
is the single completion handler — the in-process solver and any inbound event
adapter both call it, so the logic lives in one place.

Defaults are in-memory; ``configure`` swaps them (a DB-backed store, or a fresh
pair per test). Accessors are late-bound so a ``configure`` after import is
picked up by already-registered solvers.
"""

from __future__ import annotations

from tz_ps_runner.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_runner.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_runner.domain.types import JobId, Outcome
from tz_ps_runner.ports.outbound.executor import Executor
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore

_job_store: JobStore = InMemoryJobStore()
_result_store: ResultStore = InMemoryResultStore()
# One executor per deployment, selected via ``configure`` (unlike solvers, which
# are many and discovered). Lazily defaulted to InProcessExecutor to avoid an
# import cycle (the executor imports run_solve, which imports this module).
_executor: Executor | None = None


def configure(
    *,
    job_store: JobStore | None = None,
    result_store: ResultStore | None = None,
    executor: Executor | None = None,
) -> None:
    """Replace the ambient stores / executor. Pass only what you want to change."""
    global _job_store, _result_store, _executor
    if job_store is not None:
        _job_store = job_store
    if result_store is not None:
        _result_store = result_store
    if executor is not None:
        _executor = executor


def job_store() -> JobStore:
    """The ambient job store."""
    return _job_store


def result_store() -> ResultStore:
    """The ambient result store — where solvers stash artifacts and mint refs."""
    return _result_store


def executor() -> Executor:
    """The ambient executor (defaults to the in-process one)."""
    global _executor
    if _executor is None:
        from tz_ps_runner.adapters.outbound.inprocess_executor import InProcessExecutor

        _executor = InProcessExecutor()
    return _executor


def mark_running(job_id: JobId) -> None:
    """Advance a job to RUNNING; a solver calls it when work actually starts."""
    _job_store.mark_running(job_id)


def update_job_status(job_id: JobId, outcome: Outcome) -> None:
    """The single completion handler; idempotent, raises ``UnknownJobError`` if absent."""
    complete_job(_job_store, job_id, outcome)


def complete_job(store: JobStore, job_id: JobId, outcome: Outcome) -> None:
    """The store-explicit form behind ``update_job_status``; idempotent on redelivery."""
    store.record_outcome(job_id, outcome)
