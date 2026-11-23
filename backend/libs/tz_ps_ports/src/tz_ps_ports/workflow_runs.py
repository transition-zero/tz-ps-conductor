from __future__ import annotations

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

    def find_missing_step_package(self, run_id: str) -> str | None:
        """The package of the first step of the run that this process cannot run: no entry
        point announces its module, the module failed to import, or the installed step is
        older than the version the run recorded. ``None`` when this process has them all."""
        ...
