"""The take-over of the work of a process that stopped. Each process beats in the jobs
database, and each cycle of a live process continues what a process with no recent beat left:
its solves and imports through DBOS's recovery, and each of its workflow runs that this
process has the step packages for."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from dbos import DBOS, WorkflowStatusString
from tz_ps_datawarehouse import ExecutorHeartbeatStore, WorkflowRunStore
from tz_ps_models import RecordResult, WorkflowRunRecord, WorkflowRunStatus
from tz_ps_ports import WorkflowRuns

logger = logging.getLogger(__name__)

_STOP_SECONDS = 10.0

_ENDED_WITHOUT_ITS_END = "its durable workflow ended before the run recorded its end"


@dataclass
class OutputSweep:
    """When the sweep of unused step outputs last ran, held across cycles because a cycle
    runs far more often than the sweep. ``swept_at`` starts at the time the sweep is built, so
    the first sweep comes one interval after launch: a process that stops soon after launch,
    such as a notebook or the desktop app, then leaves no run marked deleted with its objects
    still there."""

    interval_seconds: float
    step_output_seconds: float
    swept_at: float = field(default_factory=time.time)
    thread: threading.Thread | None = None

    def is_due(self, now: float) -> bool:
        return now - self.swept_at >= self.interval_seconds

    def build_limit(self) -> datetime:
        return datetime.now(UTC) - timedelta(seconds=self.step_output_seconds)

    def is_running(self) -> bool:
        return self.thread is not None and self.thread.is_alive()

    def start(self, sweep: Callable[[], None]) -> None:
        """A cycle beats the heartbeat before it sweeps, so a sweep that ran in line and took
        longer than ``takeover_seconds`` would let another process take over the runs of this
        one."""
        self.thread = threading.Thread(target=sweep, name="output-sweep", daemon=True)
        self.thread.start()

    def has_finished(self, timeout: float) -> bool:
        """Waits up to ``timeout`` for the sweep to end, and answers whether it did. True
        when no sweep ever started."""
        if self.thread is None:
            return True
        self.thread.join(timeout)
        return not self.thread.is_alive()


@dataclass(frozen=True)
class TakeOver:
    """``submit_taken_over_run`` puts a run's durable workflow on this process's run queue,
    and answers False when that workflow ended, so no workflow can run it again.
    ``holds_run_workflow`` answers whether that workflow runs here or waits on that queue.
    ``stranded_run_ids`` holds each run whose hand-off raised in this process, which the next
    cycle hands off again; a process that stops leaves its runs to another's take-over."""

    executor_id: str
    heartbeats: ExecutorHeartbeatStore
    workflow_run_store: WorkflowRunStore
    workflow_runs: WorkflowRuns | None
    takeover_seconds: float
    submit_taken_over_run: Callable[[str], bool]
    holds_run_workflow: Callable[[str], bool]
    stranded_run_ids: set[str]
    output_sweep: OutputSweep

    def run_cycle(self) -> None:
        now = time.time()
        self.heartbeats.record_beat(self.executor_id, now)
        since = now - self.takeover_seconds
        self._submit_workflows_of_stopped_executors(since)
        self._submit_unowned_runs(since)
        self._submit_stranded_runs()
        self._start_unused_output_sweep(now)
        self.heartbeats.discard_beats_before(since)

    def _start_unused_output_sweep(self, now: float) -> None:
        """A step output is deleted by a clock, once its run has ended. A handover is not:
        ``tz_ps_runner.handover.discard_orphan_handovers`` says why."""
        if self.workflow_runs is None or not self.output_sweep.is_due(now):
            return
        if self.output_sweep.is_running():
            return
        self.output_sweep.swept_at = now
        self.output_sweep.start(self._discard_unused_outputs)

    def _discard_unused_outputs(self) -> None:
        runs = self.workflow_runs
        if runs is None:
            return
        try:
            deleted = runs.discard_unused_outputs(self.output_sweep.build_limit())
        except Exception:
            logger.exception("the sweep of unused step outputs failed")
            return
        if deleted:
            logger.info("deleted the step outputs of %d unused workflow runs", len(deleted))

    def _list_live_executor_ids(self, since: float) -> set[str]:
        """Read after the work it is checked against: an executor beats before it starts any
        work, so a later read holds the beat of every executor whose work an earlier read saw."""
        return {*self.heartbeats.list_live_executor_ids(since), self.executor_id}

    def _submit_workflows_of_stopped_executors(self, since: float) -> None:
        """A recovered workflow run goes back to the run queue of the process that stopped,
        which no process takes work from, so ``_submit_unowned_runs`` decides who runs it."""
        pending = _list_executors_with_pending_workflows()
        stopped = sorted(pending - self._list_live_executor_ids(since))
        if stopped:
            logger.warning("taking over the workflows of the stopped executors %s", stopped)
            # Private in DBOS 3.2.0; tests/test_durable_recovery.py holds a DBOS upgrade to it.
            DBOS._recover_pending_workflows(stopped)

    def _submit_unowned_runs(self, since: float) -> None:
        if self.workflow_runs is None:
            return
        for run in self.workflow_run_store.list_unowned_runs(since):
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
            self._submit_run_workflow(run.run_id)
        except Exception:
            self.stranded_run_ids.add(run.run_id)
            raise

    def _submit_stranded_runs(self) -> None:
        for run_id in sorted(self.stranded_run_ids):
            try:
                self._submit_stranded_run(run_id)
            except Exception:
                logger.exception("could not hand off workflow run %r", run_id)

    def _submit_stranded_run(self, run_id: str) -> None:
        # Another process takes the run over once this one's beat lapses, and a hand-off
        # then would move that process's workflow here, so the retry is a guarded write first.
        owner = self.executor_id
        is_owned = self.workflow_run_store.record_takeover(run_id, owner, owner) is (
            RecordResult.APPLIED
        )
        if is_owned and not self.holds_run_workflow(run_id):
            self._submit_run_workflow(run_id)
        self.stranded_run_ids.discard(run_id)

    def _submit_run_workflow(self, run_id: str) -> None:
        if not self.submit_taken_over_run(run_id):
            logger.error("workflow run %r failed: %s", run_id, _ENDED_WITHOUT_ITS_END)
            self.workflow_run_store.record_outcome(
                run_id, self.executor_id, WorkflowRunStatus.FAILED, note=_ENDED_WITHOUT_ITS_END
            )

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

    def __init__(
        self,
        build_take_over: Callable[[set[str], OutputSweep], TakeOver],
        interval_seconds: float,
        output_sweep: OutputSweep,
    ) -> None:
        self._build_take_over = build_take_over
        self._stranded_run_ids: set[str] = set()
        self._interval_seconds = interval_seconds
        self._output_sweep = output_sweep
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._run, name="durable-take-over", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stopped.set()
        self._thread.join(timeout=_STOP_SECONDS)
        if not self._output_sweep.has_finished(_STOP_SECONDS):
            logger.warning("a sweep of unused step outputs was still running at the stop")

    def _run(self) -> None:
        while not self._stopped.is_set():
            try:
                self._build_take_over(self._stranded_run_ids, self._output_sweep).run_cycle()
            except Exception:
                logger.exception("a take-over cycle failed")
            self._stopped.wait(self._interval_seconds)
