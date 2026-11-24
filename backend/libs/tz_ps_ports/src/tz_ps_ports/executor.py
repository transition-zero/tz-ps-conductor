"""The Executor contract — how/where a solve runs.

The async seam: an in-process executor runs the solve on a thread; later a
Celery / pub-sub / remote executor runs it on a worker or delegates it.
``submit_solve`` is fire-and-forget — it schedules the work and returns; the outcome
is recorded later by an event or callback triggered by another process (typically).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from tz_ps_models import RunInput, RunTarget


class Executor(Protocol):
    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        """Schedule the solve for this job off the caller's thread and return.

        The implementer reads the network that ``input`` names; a whole network must not
        be written into a durable queue per job.
        """
        ...

    def discard_solve(self, job_id: str) -> None:
        """Delete every durable record of this job's solve, with its children. A job that
        reached no executor, or whose records are already gone, is not an error."""
        ...

    def cancel_solve(self, job_id: str) -> None:
        """Stop scheduling work for this job: take it off its queue, end a wait between
        two attempts, and start no further attempt or publish.

        The caller records the job's cancelled outcome first. A job the executor never
        accepted, or one already ended, is not an error. A solve already running need
        not stop here: the solver sees the cancel through ``SolveRequest.cancellation``.
        """
        ...


class ImportExecutor(Protocol):
    """Kept apart from ``Executor`` because an import is not a solve: a solve-only
    executor owes it nothing."""

    def submit_import(self, import_id: str) -> None:
        """Schedule the import off the caller's thread and return. The implementer reads
        the request from the import's record, never from a queue payload."""
        ...

    def cancel_import(self, import_id: str) -> None:
        """Take a queued import off its queue, so it never starts.

        The caller records the import's cancel first. An import the executor never
        accepted, or one already ended, is not an error. A running import must be left to
        run: it reads the cancel in its record before its next step, and only its own
        steps delete a network it saved.
        """
        ...


class ExportExecutor(Protocol):
    def submit_export(self, export_id: str) -> None:
        """Schedule the export off the caller's thread and return. The implementer reads
        the request from the export's record, never from a queue payload."""
        ...

    def cancel_export(self, export_id: str) -> None:
        """Take a queued export off its queue, so it never starts.

        The caller records the export's cancel first. An export the executor never
        accepted, or one already ended, is not an error. A running export must be left to
        run: its write reads the cancel from the record and stops, and only its own steps
        delete the file it wrote.
        """
        ...


class WorkflowRunExecutor(Protocol):
    @property
    def executor_id(self) -> str:
        """The executor of this process, which runs each run that it submits."""
        ...

    def submit_workflow_run(self, run_id: str) -> None:
        """Schedule the run off the caller's thread and return. The implementer reads the run
        and its code from storage, never from a queue payload."""
        ...

    def discard_workflow_run(self, run_id: str) -> None:
        """Delete every durable record of this run's workflow, with its children. A run that
        reached no executor, or whose records are already gone, is not an error."""
        ...
