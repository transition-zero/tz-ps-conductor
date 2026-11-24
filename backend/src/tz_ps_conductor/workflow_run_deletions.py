from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from tz_ps_ports import WorkflowRunExecutor
from tz_ps_runner import Runner


@dataclass(frozen=True)
class RunnerWorkflowRunDeletions:
    """The engine reaches the runner and the durable executor through this, because only
    the composition root holds either. Each is read when a deletion runs, not when this is
    built: the engine is built while the runner still is."""

    get_runner: Callable[[], Runner]
    get_executor: Callable[[], WorkflowRunExecutor]

    def delete_solves_of(self, workflow_run_id: str) -> None:
        self.get_runner().delete_runs_of_workflow(workflow_run_id)

    def discard_workflow_run(self, workflow_run_id: str) -> None:
        self.get_executor().discard_workflow_run(workflow_run_id)

    def has_live_solves(self, workflow_run_id: str) -> bool:
        return self.get_runner().has_live_runs_of_workflow(workflow_run_id)
