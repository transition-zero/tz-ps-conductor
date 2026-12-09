from __future__ import annotations

import logging
from datetime import datetime
from typing import Final

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import ObjectKey, RecordResult, RunRetention, WorkflowRunRecord, WorkflowRunStatus
from tz_ps_ports import (
    ObjectStore,
    StepNotRecordedError,
    StepRecorder,
    WorkflowRunDeletions,
    set_log_context,
)

from tz_ps_workflow._engine import (
    EngineModule,
    EngineRun,
    add_run_in_this_process,
    run_to_end,
    start_runs_in_this_process,
    stop_runs_in_this_process,
    validate_the_run_is_not_stopping,
)
from tz_ps_workflow._recording_runs import build_recording_run_finder
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run_ends import set_run_end
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_starts import RunStart, load_run_start
from tz_ps_workflow._run_stops import RunStop
from tz_ps_workflow._step_objects import build_run_prefix
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow._stored_runs import StoredRun, load_stored_run
from tz_ps_workflow.errors import (
    NotGeneratedCodeError,
    StoredModuleChangedError,
    StoredModuleNotFoundError,
)

logger = logging.getLogger(__name__)

_CODE_FAULTS = (StoredModuleNotFoundError, StoredModuleChangedError, NotGeneratedCodeError)

_CODE_FAULT: Final = "the stored code cannot run"

_START_FAULT: Final = "the run could not start"


class WorkflowEngine:
    """The engine that the ``tz_ps_conductor.workflow_runs`` entry point announces. It reads
    each run from storage, so a run continues in any process after a restart."""

    def __init__(
        self,
        workflow_run_store: WorkflowRunStore,
        object_store: ObjectStore,
        deletions: WorkflowRunDeletions,
    ) -> None:
        self._store = workflow_run_store
        self._object_store = object_store
        self._deletions = deletions

    def run(self, run_id: str, recorder: StepRecorder) -> None:
        """Held for the whole call, so a stop of this process reaches a run whose stored code
        it has not loaded yet."""
        with set_log_context(workflow_run=run_id), add_run_in_this_process(run_id):
            record = _read_record(self._store, run_id)
            if not record.status.is_terminal:
                self._run_from_record(record, recorder)

    def _run_from_record(self, record: WorkflowRunRecord, recorder: StepRecorder) -> None:
        try:
            stored = load_stored_run(record, self._object_store)
            _run_stored(stored, self._store, self._object_store, recorder)
        except StepNotRecordedError:
            raise
        except Exception as fault:
            # The stop's no-end rule comes first: a run this process stops that holds a
            # FAILED record has ended, and the next process leaves an ended run as it is.
            validate_the_run_is_not_stopping()
            # An escape would leave the run queued or running for good.
            _record_fault(self._store, record, fault)

    def stop_runs(self, timeout_seconds: float) -> list[str]:
        return stop_runs_in_this_process(timeout_seconds)

    def start_runs(self) -> None:
        start_runs_in_this_process()

    def discard_unused_outputs(self, unused_since: datetime) -> list[str]:
        """Each run this sweep marked deleted, one whose objects it could not list or
        discard in full included: the mark is what stops a later read."""
        unused = self._store.list_runs_with_unused_outputs(unused_since)
        return [run.run_id for run in unused if self._discard_outputs_of(run)]

    def _discard_outputs_of(self, run: WorkflowRunRecord) -> bool:
        """Marks the run first, so a read that moved the last use keeps every object."""
        if self._store.mark_outputs_deleted(run.run_id, run.outputs_used_at) is not (
            RecordResult.APPLIED
        ):
            return False
        prefix = ObjectKey(build_run_prefix(run.run_id))
        kept = self._discard_each_key_under(prefix)
        if kept:
            logger.error(
                "the sweep could not discard %d object(s) of the workflow run %s, and the "
                "listing of a later sweep leaves out a run that is marked deleted, so they "
                "stay until someone removes them",
                kept,
                run.run_id,
            )
        return True

    def _discard_each_key_under(self, prefix: ObjectKey) -> int:
        """Answers how many objects it could not discard. One key that raises must not stop
        the keys after it, nor the runs after this one."""
        kept = 0
        for key in self._list_keys_under(prefix):
            try:
                self._object_store.discard(key)
            except Exception:
                logger.exception("the sweep could not discard the object %s", key)
                kept += 1
        return kept

    def _list_keys_under(self, prefix: ObjectKey) -> list[ObjectKey]:
        """Empty when the listing raises, so a store that cannot list one run leaves the
        runs after it to the same sweep. The run stays marked deleted, so a read of it
        raises rather than finding its objects half gone."""
        try:
            return list(self._object_store.iterate_keys_under(prefix))
        except Exception:
            logger.exception("the sweep could not list the objects of the run under %s", prefix)
            return []

    def discard_expired_runs(self, retention: RunRetention, now: datetime) -> list[str]:
        discarded = [
            run_id
            for run_id in self._store.list_expired_runs(retention, now)
            if self._discard_unless_a_solve_runs(run_id)
        ]
        if discarded:
            logger.info("deleted %d expired workflow runs", len(discarded))
        return discarded

    def _discard_unless_a_solve_runs(self, run_id: str) -> bool:
        """Answers whether the run went. A run that a solve still writes to is left for
        the next sweep."""
        if self._deletions.has_live_solves(run_id):
            logger.info("keeping expired workflow run %r while a solve of it runs", run_id)
            return False
        self._discard_run(run_id)
        return True

    def _discard_run(self, run_id: str) -> None:
        """The record goes last, so a crash leaves the next sweep to finish the run."""
        self._deletions.delete_solves_of(run_id)
        self._deletions.discard_workflow_run(run_id)
        self._discard_objects_of(run_id)
        self._store.delete(run_id)

    def _discard_objects_of(self, run_id: str) -> None:
        # Read the listing whole first: the loop deletes what the iterator walks.
        for key in self._list_keys_under(ObjectKey(build_run_prefix(run_id))):
            self._object_store.discard(key)

    def find_missing_step_package(self, run_id: str) -> str | None:
        registry = discover_steps()
        required = self._store.get(run_id).request.steps
        return next((step.package for step in required if not registry.can_run(step)), None)


def _read_record(store: WorkflowRunStore, run_id: str) -> WorkflowRunRecord:
    """Raises the store's error, and a handle in this process then raises it too."""
    try:
        return store.get(run_id)
    except Exception as fault:
        set_run_end(run_id, fault)
        raise


def _run_stored(
    stored: StoredRun, store: WorkflowRunStore, object_store: ObjectStore, recorder: StepRecorder
) -> None:
    run_id = stored.record.run_id
    report = RunReport(run_id, stored.record.executor_id, store)
    finder = build_recording_run_finder(stored.record, report.list_steps, store)
    outputs = stored.build_outputs(object_store, finder)
    previews = StepPreviews(run_id, object_store)
    module = EngineModule(stored.load_entry_function(), stored.build_condition_names())
    stop = RunStop(stored.record.request.up_to_step_key)
    start = _load_run_start(stored, store)
    run_to_end(
        EngineRun(
            run_id,
            recorder,
            report,
            outputs,
            module,
            previews,
            stored.values,
            stored.solve_params,
            stop,
            start,
            object_store,
            store,
        )
    )
    set_run_end(run_id, report.ended.exception())


def _load_run_start(stored: StoredRun, store: WorkflowRunStore) -> RunStart:
    """The earlier run has ended, so a replay reads the same rows."""
    request = stored.record.request
    if request.from_run_id is None or request.from_step_key is None:
        return RunStart(None)
    return load_run_start(
        store, stored.graph, earlier_run_id=request.from_run_id, step_key=request.from_step_key
    )


def _record_fault(store: WorkflowRunStore, record: WorkflowRunRecord, fault: Exception) -> None:
    """Raises the store's error when it cannot record the end, and a handle in this process
    then raises it too."""
    run_id = record.run_id
    reason = _CODE_FAULT if isinstance(fault, _CODE_FAULTS) else _START_FAULT
    note = f"{reason}: {fault}"
    logger.error("workflow run %s failed: %s", run_id, note)
    try:
        store.record_outcome(run_id, record.executor_id, WorkflowRunStatus.FAILED, note=note)
    except Exception as error:
        set_run_end(run_id, error)
        raise
    set_run_end(run_id)
