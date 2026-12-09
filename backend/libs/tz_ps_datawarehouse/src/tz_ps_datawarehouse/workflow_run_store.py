from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import Protocol

from pydantic import BaseModel, ConfigDict
from tz_ps_models import (
    RecordResult,
    RunRetention,
    SavedStepOutput,
    StepRecord,
    WorkflowReportRecord,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)


class WorkflowRunFilter(BaseModel):
    """Each field given narrows the runs to those that match it; a field left None narrows
    nothing, so a filter with no project keeps a run that names no project too.
    ``is_latest_of_each_workflow`` keeps only the newest run of each workflow name in each
    project, and no run that names no workflow."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str | None = None
    workflow_name: str | None = None
    is_latest_of_each_workflow: bool = False


class SavedProjectSpan(BaseModel):
    """The saves that a run of ``project`` wrote at or after ``saved_from`` and before
    ``saved_before``. A bound left None is open."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    saved_from: datetime | None = None
    saved_before: datetime | None = None


class SavedStepOutputFilter(BaseModel):
    """Each field given narrows the saves to those that match it; a field left None narrows
    nothing. ``spans`` keeps the saves inside any one of them, so an empty tuple keeps none;
    it names the project of the run, as ``project`` does, under each name a rename gave it."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    workflow_run_id: str | None = None
    project: str | None = None
    workflow_name: str | None = None
    spans: tuple[SavedProjectSpan, ...] | None = None


class WorkflowRunStore(Protocol):
    """Every method but ``create`` raises WorkflowRunNotFoundError for a run that nobody
    created."""

    def create(
        self,
        run_id: str,
        request: WorkflowRunRequest,
        *,
        executor_id: str,
        idempotency_key: str | None = None,
    ) -> WorkflowRunRecord:
        """Records the run as queued, run by ``executor_id``, and answers the record the store
        now holds for it. Raises WorkflowRunAlreadyExistsError for a run id that the store
        holds, and NulCharacterError, writing nothing, when ``run_id``, ``executor_id`` or
        ``idempotency_key`` holds the NUL character.

        A request that names a workflow version is a run of a stored workflow, and one stored
        workflow has one live run: a second one raises WorkflowRunInProgressError, naming the
        live run, and writes nothing. A request that names no version takes no guard.

        ``idempotency_key`` lets a client retry a start it never got an answer for without
        running twice. An implementer must guarantee:

        - key None — always a fresh run, and nothing recorded against any key.
        - key "" — raises EmptyIdempotencyKeyError. That is what an unset or defaulted config
          value looks like, and claiming it would collapse unrelated starts onto one run. A
          caller wanting no deduplication passes None.
        - key unseen — a fresh run, with the key recorded in the same atomic step as the run.
          Two concurrent claims on one key must not both create.
        - key seen, same ``request`` — the run the key holds, however it ended, and no second
          run. It is answered before the guard above, so a retry of a stored workflow's start
          is not refused as a second live run.
        - key seen, different ``request`` — raises IdempotencyConflictError.

        The live run can end between a refused write and the read of what refused it,
        which leaves the workflow free. The run is then written, rather than refused for
        a run that has ended."""
        ...

    def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        """The run a key already holds, or None when the key is unseen. A caller checks this
        before it resolves a request, because resolution can change between a start and its
        retry: a ``NetworkRef`` with no version pins whatever is current at that moment."""
        ...

    def get(self, run_id: str) -> WorkflowRunRecord: ...

    def list_steps(self, run_id: str) -> list[StepRecord]:
        """In the order that the store first held each step."""
        ...

    def mark_running(self, run_id: str) -> WorkflowRunStatus:
        """Answers the status that the run holds after the write. An ended run stays ended,
        and a repeated start keeps the first ``started_at``."""
        ...

    def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> RecordResult:
        """Adds each step that the store does not hold, and replaces each step that it holds
        as running, keeping its first ``started_at``. A step that ended is never replaced,
        so a replay of the run writes again only what the store does not hold as ended.

        A write for a run that ended writes nothing and answers CONFLICT: a process that
        stalled past its beat reaches the store after a cancel ended its run, and a step
        added then would stay running for ever, because no take-over of an ended run ends
        it. The caller must run no further step of a run that answers CONFLICT, because
        another process may hold it."""
        ...

    def record_report(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> None:
        """Keeps the report of a collect step, replacing the one it holds for that step, so a
        replay writes the same report again. Raises NulCharacterError, writing nothing, when
        ``step_key`` or ``report_json`` holds the NUL character."""
        ...

    def find_report(self, run_id: str, step_key: str) -> WorkflowReportRecord | None:
        """None when the run holds no report for that step, which a collect step that has not
        ended does not."""
        ...

    def list_reports(self, run_id: str) -> list[WorkflowReportRecord]:
        """In the order of the step keys."""
        ...

    def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]:
        """Each queued or running run whose executor has no beat at or after ``since``, or that
        names no executor, in the order the store created them. The runs and the beats are
        read in one statement, so a run is never seen without the beat written before it."""
        ...

    def record_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> RecordResult:
        """Moves a live run from ``held_by`` to ``executor_id``, and clears its note, in one
        write guarded on both. So of the processes that take over one run, one alone gets
        APPLIED; another gets CONFLICT, as does a run that has ended. Raises
        NulCharacterError, writing nothing, when ``executor_id`` holds the NUL character."""
        ...

    def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult:
        """Sets the note of a live run that ``held_by`` still runs, for example what it waits
        for. A run that another process took over, or that has ended, keeps its note, and the
        answer is CONFLICT. Raises NulCharacterError, writing nothing, when ``note`` holds the
        NUL character."""
        ...

    def record_cancel(self, run_id: str, since: float) -> RecordResult:
        """Cancels a live run: it is marked to stop before its next step, and ended as
        cancelled at once when no executor with a beat at or after ``since`` holds it. Both
        writes go in one transaction, so no reader sees a run that is ended but not marked.
        The mark stands whether or not a live process holds the run, so a held run stops at
        its next step. ``since`` is the take-over limit, so a run whose process stopped does
        not wait for one that will never read the mark. A run that has ended is left as it
        is, and the answer is CONFLICT. The run's RUNNING steps end as cancelled with it,
        because no process is left to end them, and its note goes with it, because such a
        run carries the note that it waits for a process with its step package."""
        ...

    def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        """Ends a live run that ``held_by`` still runs. A process that another took the run from
        gets CONFLICT. No recorded end is ever replaced. ``note`` says why a run failed where no
        step's row says it. Raises ValueError when ``status`` is not an end, and NulCharacterError
        when ``note`` holds the NUL character, writing nothing either way."""
        ...

    def record_saved_step_output(self, saved: SavedStepOutput) -> None:
        """Records one save of a step's output. A save that is written twice, by a replay of
        the ``save`` step or by a second ``save_step_output`` of the same output to the same
        name, writes one row: the run, the step and the version name it."""
        ...

    def record_outputs_used(self, run_id: str, used_at: datetime) -> RecordResult:
        """Moves the time of the last use of the run's step outputs. CONFLICT once the sweep
        has deleted them, so a read either keeps the run another cache time or learns that it
        is gone."""
        ...

    def list_runs_with_unused_outputs(self, unused_since: datetime) -> list[WorkflowRunRecord]:
        """Each ended run whose step outputs are still there and whose last use is before
        ``unused_since``, the least recently used first. A live run is never listed, whatever
        its age, so no deletion by a clock can reach a run that a replay continues. Nor is a
        run whose outputs another run reads: a run from a step reuses them where they are. The
        start of such a run records a use of the run it continues, and the reader holds it from
        the moment that run is created, not from its first reuse."""
        ...

    def mark_outputs_deleted(self, run_id: str, used_at: datetime | None) -> RecordResult:
        """Marks the run's step outputs deleted, guarded on ``used_at`` still being the last
        use and on no other run reading them. CONFLICT when a read moved it, when a run from a
        step of this one was created after the listing, or when they are already marked."""
        ...

    def list_saved_step_outputs(
        self, filter: SavedStepOutputFilter | None = None
    ) -> list[SavedStepOutput]:
        """The saves that match, oldest first. A row stays after the run record is gone."""
        ...

    def list_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        """The id of each run that ``retention`` does not keep at ``now``, oldest first.

        A run is past its age when its ``finished_at`` is at or before
        ``now - retention.kept_for``. When ``keeps_earlier_runs`` is False, an ended run is
        also answered when a run of the same project and workflow name ended later. A
        queued or running run is never answered, however old, and a run that names no
        workflow name is answered by the age rule alone.
        """
        ...

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]:
        """The runs that ``filter`` keeps, newest first, skipping ``offset`` and holding at
        most ``limit``. A run that a newer vocabulary wrote is logged and left out, so a
        window can hold fewer than ``limit``. An implementer must take the window in the
        query, and must put runs created at one time in the same order in every window."""
        ...

    def read_count(self, filter: WorkflowRunFilter | None = None) -> int:
        """How many runs ``filter`` keeps, with each run that ``list`` leaves out."""
        ...

    def delete(self, run_id: str) -> None:
        """Deletes the run and its step records."""
        ...


class AsyncWorkflowRunStore(Protocol):
    """Each method keeps the contract that ``WorkflowRunStore`` documents for its namesake."""

    async def create(
        self,
        run_id: str,
        request: WorkflowRunRequest,
        *,
        executor_id: str,
        idempotency_key: str | None = None,
    ) -> WorkflowRunRecord: ...

    async def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None: ...

    async def get(self, run_id: str) -> WorkflowRunRecord: ...

    async def list_steps(self, run_id: str) -> list[StepRecord]: ...

    async def mark_running(self, run_id: str) -> WorkflowRunStatus: ...

    async def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> RecordResult: ...

    async def record_report(
        self, run_id: str, step_key: str, report_json: str, *, held_by: str | None = None
    ) -> None: ...

    async def find_report(self, run_id: str, step_key: str) -> WorkflowReportRecord | None: ...

    async def list_reports(self, run_id: str) -> list[WorkflowReportRecord]: ...

    async def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]: ...

    async def record_takeover(
        self, run_id: str, held_by: str | None, executor_id: str
    ) -> RecordResult: ...

    async def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult: ...

    async def record_cancel(self, run_id: str, since: float) -> RecordResult: ...

    async def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult: ...

    async def record_saved_step_output(self, saved: SavedStepOutput) -> None: ...

    async def list_saved_step_outputs(
        self, filter: SavedStepOutputFilter | None = None
    ) -> list[SavedStepOutput]: ...

    async def record_outputs_used(self, run_id: str, used_at: datetime) -> RecordResult: ...

    async def list_runs_with_unused_outputs(
        self, unused_since: datetime
    ) -> list[WorkflowRunRecord]: ...

    async def mark_outputs_deleted(self, run_id: str, used_at: datetime | None) -> RecordResult: ...
    async def list_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]: ...

    async def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]: ...

    async def read_count(self, filter: WorkflowRunFilter | None = None) -> int: ...

    async def delete(self, run_id: str) -> None: ...
