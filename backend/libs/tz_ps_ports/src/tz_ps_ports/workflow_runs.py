from __future__ import annotations

from datetime import datetime
from typing import Protocol

from tz_ps_models import RunRetention

from tz_ps_ports.step_recorder import StepRecorder


class WorkflowRunDeletions(Protocol):
    """What the engine cannot delete by itself, because only the composition root holds the
    runner and the durable executor. An implementer must leave nothing of the run in either.
    Both calls are safe to make again for a run that is already gone."""

    def delete_solves_of(self, workflow_run_id: str) -> None:
        """Deletes each solve run of the workflow run, with its jobs, its log lines and the
        durable workflow of each job."""
        ...

    def discard_workflow_run(self, workflow_run_id: str) -> None:
        """Deletes the durable workflow of the run itself, with its children."""
        ...

    def has_live_solves(self, workflow_run_id: str) -> bool:
        """True while a solve of the run has a job that has not ended. A cancelled run
        records its end while its solve runs on, so a deletion then would delete the rows
        that the solve records its outcome into."""
        ...


class WorkflowRuns(Protocol):
    """Satisfied by the engine of ``tz_ps_workflow``, which announces it in the
    ``tz_ps_conductor.workflow_runs`` entry point group."""

    def run(self, run_id: str, recorder: StepRecorder) -> None:
        """Runs the run from its stored code to its end, and records the end in the workflow
        run store. After a restart it is called again with a recorder that answers each
        recorded step from its record. A run whose stored code cannot run is recorded as
        failed and does not raise; a run that has ended is left as it is. When the recorder
        raises ``StepNotRecordedError``, it records no end and raises that error, so the run
        continues after a restart. A run that ``stop_runs`` stops raises
        ``WorkflowRunStoppedError`` the same way, and a caller must let it escape."""
        ...

    def stop_runs(self, timeout_seconds: float) -> list[str]:
        """Stops each run this process runs now, and answers the run ids whose work it could
        not stop within ``timeout_seconds``.

        An implementer must record no end and no step outcome for a run it stops, so that
        another process continues the run from the records it has. It must not report a run
        as stopped while work of that run still runs in a thread: a cancel of the wait on a
        thread does not end the thread, so such a run is answered unless its thread ends
        inside the limit. It must also refuse every run that reaches it after this call,
        until ``start_runs``. It raises nothing, because the caller stops a process.
        """
        ...

    def start_runs(self) -> None:
        """Lets this process run workflow runs again, after a ``stop_runs`` of this process.

        A caller calls it before it starts a durable runtime, because ``stop_runs`` refuses
        every run that reaches the implementer after it: a run that reached the implementer
        between the stop and the end of the process would run while another process takes it
        over. It raises nothing, and a call without a stop before it changes nothing.
        """
        ...

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        """Deletes every step output of each ended run whose outputs nobody used since
        ``unused_since``, and answers the run ids it deleted, the least recently used first.
        An implementer must never delete the outputs of a run that has not ended, whatever
        their age: a run can wait any time for a process with its step package, and a replay
        reads its recorded outputs. It must mark the run before it deletes anything, with a
        write guarded on the last use it read, so a read that moved that use keeps the run
        whole."""
        ...

    def discard_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        """Deletes each ended run that ``retention`` does not keep at ``now``, and answers
        their ids, oldest first. A queued or running run is never deleted.

        One run owns five things, and they go in this order: its solve runs with their
        durable workflows, the durable workflow of the run itself, every object under its
        own prefix, then its record last. The record is what a later sweep finds, so a run
        that a crash left half deleted is deleted again from the start. A network version
        that the run saved stays, and so does its code object.
        """
        ...

    def find_missing_step_package(self, run_id: str) -> str | None:
        """The package of the first step of the run that this process cannot run: no entry
        point announces its module, the module failed to import, or the installed step is
        older than the version the run recorded. ``None`` when this process has them all."""
        ...
