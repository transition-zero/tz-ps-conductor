"""The take-over of the work of a process that stopped. Each process beats in the jobs
database, and each cycle of a live process continues what a process with no recent beat left:
its solves and imports through DBOS's recovery, and each of its workflow runs that this
process has the step packages for."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from dbos import DBOS, WorkflowStatusString
from tz_ps_datawarehouse import ExecutorHeartbeatStore, WorkflowRunStore
from tz_ps_models import RecordResult, WorkflowRunRecord, WorkflowRunStatus
from tz_ps_ports import WorkflowRuns

logger = logging.getLogger(__name__)

_STOP_SECONDS = 10.0

_ENDED_WITHOUT_ITS_END = "its durable workflow ended before the run recorded its end"


@dataclass(frozen=True)
class TakeOver:
    """``submit_taken_over_run`` puts a run's durable workflow on this process's run queue,
    and answers False when that workflow ended, so no workflow can run it again."""

    executor_id: str
    heartbeats: ExecutorHeartbeatStore
    workflow_run_store: WorkflowRunStore
    workflow_runs: WorkflowRuns | None
    takeover_seconds: float
    submit_taken_over_run: Callable[[str], bool]

    def run_cycle(self) -> None:
        now = time.time()
        self.heartbeats.record_beat(self.executor_id, now)
        since = now - self.takeover_seconds
        live = {*self.heartbeats.list_live_executor_ids(since), self.executor_id}
        self._submit_workflows_of_stopped_executors(live)
        self._submit_unowned_runs(live)
        self.heartbeats.discard_beats_before(since)

    def _submit_workflows_of_stopped_executors(self, live: set[str]) -> None:
        """A recovered workflow run goes back to the run queue of the process that stopped,
        which no process takes work from, so ``_submit_unowned_runs`` decides who runs it."""
        stopped = sorted(_list_executors_with_pending_workflows() - live)
        if stopped:
            logger.warning("taking over the workflows of the stopped executors %s", stopped)
            # Private in DBOS 3.2.0; tests/test_durable_recovery.py holds a DBOS upgrade to it.
            DBOS._recover_pending_workflows(stopped)

    def _submit_unowned_runs(self, live: set[str]) -> None:
        if self.workflow_runs is None:
            return
        for run in self.workflow_run_store.list_unowned_runs(live):
            try:
                self._submit_unowned_run(self.workflow_runs, run)
            except Exception:
                # One run must not stop this process from taking over the others.
                logger.exception("could not take over workflow run %r", run.run_id)

    def _submit_unowned_run(self, workflow_runs: WorkflowRuns, run: WorkflowRunRecord) -> None:
        missing = workflow_runs.find_missing_step_package(run.run_id)
        if missing is not None:
            self._record_missing_package(run, missing)
            return
        store = self.workflow_run_store
        if store.record_takeover(run.run_id, run.executor_id, self.executor_id) is not (
            RecordResult.APPLIED
        ):
            return
        try:
            is_submitted = self.submit_taken_over_run(run.run_id)
        except Exception:
            self._release_takeover(run)
            raise
        if not is_submitted:
            logger.error("workflow run %r failed: %s", run.run_id, _ENDED_WITHOUT_ITS_END)
            store.record_outcome(
                run.run_id, self.executor_id, WorkflowRunStatus.FAILED, note=_ENDED_WITHOUT_ITS_END
            )

    def _release_takeover(self, run: WorkflowRunRecord) -> None:
        """Hands the run back to the process that stopped, so the next cycle takes it over
        again. A run that names no process stays with this one."""
        if run.executor_id is not None:
            self.workflow_run_store.record_takeover(run.run_id, self.executor_id, run.executor_id)

    def _record_missing_package(self, run: WorkflowRunRecord, package: str) -> None:
        note = f"waiting for a process with step package {package!r}"
        if run.note != note:
            logger.warning(
                "leaving workflow run %r: this process has no step package %r", run.run_id, package
            )
            self.workflow_run_store.record_note(run.run_id, run.executor_id, note)


def _list_executors_with_pending_workflows() -> set[str]:
    pending = DBOS.list_workflows(
        status=WorkflowStatusString.PENDING.value,
        app_version=DBOS.application_version,
        load_input=False,
        load_output=False,
    )
    return {status.executor_id for status in pending if status.executor_id is not None}


class TakeOverLoop:
    """Runs a cycle at once and then every ``interval_seconds``, on a daemon thread, until
    ``stop``. A cycle that raises is logged, and the next one runs."""

    def __init__(self, build_take_over: Callable[[], TakeOver], interval_seconds: float) -> None:
        self._build_take_over = build_take_over
        self._interval_seconds = interval_seconds
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._run, name="durable-take-over", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stopped.set()
        self._thread.join(timeout=_STOP_SECONDS)

    def _run(self) -> None:
        while not self._stopped.is_set():
            try:
                self._build_take_over().run_cycle()
            except Exception:
                logger.exception("a take-over cycle failed")
            self._stopped.wait(self._interval_seconds)
