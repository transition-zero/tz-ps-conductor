"""The RunStore outbound (driven) port: the record of a solve, and the jobs that are
attempts to execute it.

One port holds both, because the two are written together: a submission creates a run
and its first job, and a successful outcome finishes the run. An implementer must make
each of those one atomic write, or a crash can leave a run whose results are readable
reporting that it never finished.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import NamedTuple, Protocol

from pydantic import BaseModel, ConfigDict, JsonValue
from tz_ps_models import (
    Job,
    JobAttempt,
    JobStatus,
    LogLine,
    NetworkKey,
    Outcome,
    RecordResult,
    Run,
    RunInput,
    RunLog,
    RunMeasurements,
    RunTarget,
    RunView,
    StorableText,
    VersionId,
)


class RunRequest(BaseModel):
    """What a solve was asked to do, and what a replayed idempotency key is compared
    against."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    input: RunInput
    target: RunTarget
    solve_params: Mapping[str, JsonValue] = {}
    method: StorableText


class RunNameSpan(BaseModel):
    """The runs submitted under ``project``, and ``network`` when given, created at or
    after ``created_from`` and before ``created_before``. A bound left None is open."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    network: str | None = None
    created_from: datetime | None = None
    created_before: datetime | None = None


class RunFilter(BaseModel):
    """Each field given narrows the runs to those whose network matches it; a field left
    None narrows nothing, so a filter naming a network but no project matches that name in
    every project. ``spans`` keeps the runs inside any one of them, so an empty tuple
    keeps none. ``is_in_flight`` keeps the runs whose latest job has not ended."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str | None = None
    network: str | None = None
    version_id: VersionId | None = None
    spans: tuple[RunNameSpan, ...] | None = None
    is_in_flight: bool = False


class RunSubmission(NamedTuple):
    """A claimed run and the initial job created in the same durable operation."""

    run_id: str
    job_id: str
    is_new: bool


class RunStore(Protocol):
    def submit(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunSubmission:
        """Record a solve, claim its idempotency key and create its first job, atomically.

        Raises UnpinnedNetworkError if ``request.input`` is a ``StoredVersionInput`` whose
        network names no ``version_id``: a run's results answer for one stored version,
        and which one cannot be worked out after the fact.

        ``idempotency_key`` lets a client retry a submission it never got an answer for
        without solving twice. An implementer must guarantee:

        - key None — always a fresh run, ``is_new`` True, and nothing recorded against
          any key.
        - key "" — raises EmptyIdempotencyKeyError. That is what an unset or defaulted
          config value looks like, and claiming it would collapse unrelated submissions
          onto one run. A caller wanting no deduplication passes None.
        - key holding the NUL character — raises NulCharacterError, as no stored text may
          hold it.
        - key unseen — a fresh run, ``is_new`` True, with the key recorded *in the same
          atomic step* as the run. Two concurrent claims on one key must not both create.
        - key seen, same ``request`` — the existing run and its first job, ``is_new``
          False. That holds however the run ended: a key whose run failed answers with
          the failed run, and starts no further attempt. A caller wanting another
          attempt submits again with no key or with a new one.
        - key seen, different ``request`` — raises IdempotencyConflictError. Returning
          the original run would silently answer for something other than what was asked
          for.
        """
        ...

    def get(self, run_id: str) -> Run:
        """Load a run by id. Raises RunNotFoundError if absent."""
        ...

    def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None:
        """The run that ``submit`` recorded under ``idempotency_key``, however it ended,
        or None when no submission claimed the key. Compares no request, so it never
        raises IdempotencyConflictError. Raises NulCharacterError for a key holding NUL,
        as ``submit`` does."""
        ...

    def get_view(self, run_id: str) -> RunView:
        """The run with its latest attempt, read in one snapshot.

        An implementer must not read the two apart: ``record_outcome`` lands between them,
        and the view then pairs a succeeded attempt with a run that has no result yet.
        Raises RunNotFoundError if absent.
        """
        ...

    def exists(self, run_id: str) -> bool: ...

    def create_job(self, run_id: str) -> str:
        """Create a job in the SUBMITTED state as a further attempt at ``run_id``.

        Deduplicating a resubmission is ``submit``'s job, not this one: a retry of a run
        that failed is a second attempt at the same solve and must create a second
        record here.
        """
        ...

    def get_job(self, job_id: str) -> Job:
        """Load a job by id. Raises UnknownJobError if absent."""
        ...

    def has_job(self, job_id: str) -> bool: ...

    def get_latest_job(self, run_id: str) -> Job:
        """The run's most recent attempt, whose status is the run's.

        Raises RunNotFoundError if the run has no attempt: ``submit`` creates a run and
        its first job together, so no attempt means no run.
        """
        ...

    def mark_running(self, job_id: str) -> JobStatus:
        """Advance a job to RUNNING, stamping its ``started_at`` the first time, and
        return its status after the call.

        Returns RUNNING when applied. If the job is already terminal it is left
        untouched and its terminal status is returned — a late or redelivered
        'started' is absorbed, not an error, so an out-of-process caller can ack the
        delivery instead of looping. Raises UnknownJobError if the job is absent.
        """
        ...

    def mark_publishing(self, job_id: str) -> JobStatus:
        """Record that the job began to write its results, the first time only, and
        return its status after the call.

        A job that is not live is left untouched. From this call on, a cancel of the job
        is refused, so a cancelled run never has a result version. Raises
        UnknownJobError if the job is absent.
        """
        ...

    def mark_cancelled(self, job_id: str) -> JobStatus:
        """Record a cancelled outcome on a live job that has not begun to publish, and
        return the job's status after the call.

        Any other job is left untouched. Raises UnknownJobError if the job is absent.
        """
        ...

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        """Attach a terminal outcome, stamping the job's ``finished_at`` whatever the
        outcome, and for a success finish the run, atomically.

        The run's ``finished_at`` is written in the same step as the outcome, so a run
        whose attempt succeeded can never read as unfinished. The caller stores the
        results before it calls this, which is what makes the run's ``finished_at`` mean
        the results are readable.

        ``measurements`` are written onto the run beside ``output_version_id``, by the
        same rule, except that a failure's are dropped: a run reports them only once it
        has succeeded.

        ``output_version_id`` is the network version the caller wrote the results
        onto, recorded whether the outcome succeeded or failed: a failed run still
        authors a version, carrying its status and no outputs. It stays None for a
        run whose target is not a ``NewVersionTarget``, which authors no version.

        APPLIED when written; DUPLICATE if the same terminal status was already
        recorded (first write stands); CANCELLED if the job was cancelled first, which
        is not a fault; CONFLICT if a *different* terminal status was refused — a
        genuine fault the adapter logs, which an out-of-process caller should alert on
        and ack, never retry. Raises UnknownJobError if absent.
        """
        ...

    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        """Add ``lines`` after the attempt's last line, keeping it within the store's
        ``LogCap``.

        Past the cap the lines between the head and the tail are dropped, and one
        ``CONDUCTOR`` line where they were counts them. Writes nothing, and does not raise,
        once the job has ended, in the statement that writes, so a line a cancelled solve
        sends late is not kept. Raises UnknownJobError if absent.
        """
        ...

    def restart_log(self, job_id: str, attempt: int) -> None:
        """Drop every line of this attempt, and no other's, before a recovered step
        writes it again.

        When there was a line to drop, a ``CONDUCTOR`` line notes the restart and the
        attempt's ``restart`` count rises, so a caller may restart every attempt before
        its first write. Raises UnknownJobError
        if absent.
        """
        ...

    def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog:
        """At most ``limit`` lines of one attempt at the run, in ``seq`` order.

        With ``after``, the first lines whose ``seq`` is greater; without it, the last
        ``limit`` lines. ``attempt`` None reads the attempt that wrote the run's most
        recent line. Raises RunNotFoundError if the run is absent.
        """
        ...

    def read_latest_runs(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> dict[NetworkKey, RunView]:
        """The newest run inside each network's spans, paired with its most recent
        attempt. A network whose spans hold no run is left out, and so is one given no
        span.

        An implementer must answer a whole page of networks in a number of queries that
        its own bound-value limit decides, never one for each network: a listing of
        networks asks this once for its page, and the client polls that listing.

        The caller owns the names. A run carries the project and network it was submitted
        under, and a rename frees that name for another network, so only the spans say
        which network a run belongs to. Two networks' spans must hold no run in common:
        an implementer gives such a run to one of them alone, and which one is undefined.
        """
        ...

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list_jobs(self, run_id: str | None = None) -> list[Job]:
        """Jobs in creation order, optionally only the attempts at one run."""
        ...

    def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        """Runs paired with their most recent attempt, newest first, narrowed by
        ``filter``, skipping ``offset`` and holding at most ``limit``.

        An implementer must take the window in the query rather than read every run and
        slice: a deployment's runs grow without bound.

        Pairing here rather than in the caller is what keeps a listing one read: a run's
        reported state is its latest attempt's, so a listing that answered runs alone
        would be followed by one read per run.
        """
        ...

    def read_count(self, filter: RunFilter | None = None) -> int:
        """How many runs ``list`` holds for ``filter`` across every window."""
        ...


class DurableRunStore(RunStore, Protocol):
    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        """Claim the job for a workflow, and report whether this call took it.

        Written before the workflow is enqueued: a crash in between leaves an id
        whose workflow does not exist, which reconciliation can see and fail. The
        reverse order would leave a live workflow the store cannot find.

        APPLIED when this call claimed the job. DUPLICATE when a workflow already
        holds it, and then the caller must not enqueue: two callers can read one job
        as undispatched at the same time, and this claim is the only thing that stops
        both of them starting a workflow for it. A job that has ended is never claimed:
        CANCELLED when a cancel ended it, else DUPLICATE. Raises UnknownJobError if absent.
        """
        ...

    def list_pending_dispatches(self) -> list[Job]:
        """The non-terminal jobs, in creation order, each carrying the workflow
        dispatched for it, or None when no dispatch ever claimed it.

        Both are wanted: a job nothing claimed is exactly what the start-up sweep must
        fail, so this must not filter on the workflow id being set.
        """
        ...


class AsyncRunStore(Protocol):
    """Each method keeps the contract that ``RunStore`` documents for its namesake."""

    async def submit(
        self, request: RunRequest, *, idempotency_key: str | None = None
    ) -> RunSubmission: ...

    async def get(self, run_id: str) -> Run: ...

    async def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None: ...

    async def get_view(self, run_id: str) -> RunView: ...

    async def exists(self, run_id: str) -> bool: ...

    async def create_job(self, run_id: str) -> str: ...

    async def get_job(self, job_id: str) -> Job: ...

    async def has_job(self, job_id: str) -> bool: ...

    async def get_latest_job(self, run_id: str) -> Job: ...

    async def mark_running(self, job_id: str) -> JobStatus: ...

    async def mark_publishing(self, job_id: str) -> JobStatus: ...

    async def mark_cancelled(self, job_id: str) -> JobStatus: ...

    async def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult: ...

    async def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None: ...

    async def restart_log(self, job_id: str, attempt: int) -> None: ...

    async def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog: ...

    async def read_latest_runs(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> dict[NetworkKey, RunView]: ...

    async def list_jobs(self, run_id: str | None = None) -> list[Job]: ...

    async def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]: ...

    async def read_count(self, filter: RunFilter | None = None) -> int: ...


class AsyncDurableRunStore(AsyncRunStore, Protocol):
    """Each method keeps the contract that ``DurableRunStore`` documents for its namesake."""

    async def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult: ...

    async def list_pending_dispatches(self) -> list[Job]: ...
