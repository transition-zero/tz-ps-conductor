from __future__ import annotations

from datetime import datetime
from typing import Protocol

from tz_ps_ports.step_recorder import StepRecorder


class WorkflowRuns(Protocol):
    """Satisfied by the engine of ``tz_ps_workflow``, which announces it in the
    ``tz_ps_conductor.workflow_runs`` entry point group."""

    def run(self, run_id: str, recorder: StepRecorder) -> None:
        """Runs the run from its stored code to its end, and records the end in the workflow
        run store. After a restart it is called again with a recorder that answers each
        recorded step from its record. A run whose stored code cannot run is recorded as
        failed and does not raise; a run that has ended is left as it is. When the recorder
        raises ``StepNotRecordedError``, it records no end and raises that error, so the run
        continues after a restart."""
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

    def find_missing_step_package(self, run_id: str) -> str | None:
        """The package of the first step of the run that this process cannot run: no entry
        point announces its module, the module failed to import, or the installed step is
        older than the version the run recorded. ``None`` when this process has them all."""
        ...
