"""What durable execution needs from a job store, beyond the JobStore port.

Reconciliation has to know which workflow currently carries a job, and which jobs
are still owed an answer — neither of which the JobStore contract covers. Stating
it as a Protocol rather than importing a concrete store is what lets the storage
backend change (SQLite today, Postgres later) without touching this package.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from tz_ps_datawarehouse import JobStore
from tz_ps_models import JobId


class PendingDispatch(Protocol):
    """A non-terminal job and the workflow last dispatched for it, if any."""

    @property
    def job_id(self) -> JobId: ...

    @property
    def workflow_id(self) -> str | None: ...


class DispatchLog(Protocol):
    """All the executor needs: somewhere to note the workflow it just enqueued."""

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None: ...


class DurableJobStore(JobStore, DispatchLog, Protocol):
    """A store that can both hold job records and track the workflows carrying them.

    A backend that cannot do the second cannot support durable execution, so the
    composition root's wiring will not type-check against it.
    """

    # Sequence, not list: list is invariant, so a backend returning its own concrete
    # row type could never satisfy list[PendingDispatch].
    def pending_dispatches(self) -> Sequence[PendingDispatch]: ...
