from __future__ import annotations

import logging
from datetime import datetime
from typing import Final

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import ObjectKey, RunRetention, WorkflowRunRecord, WorkflowRunStatus
from tz_ps_ports import (
    ObjectStore,
    StepNotRecordedError,
    StepRecorder,
    WorkflowRunDeletions,
)

from tz_ps_workflow._engine import EngineModule, EngineRun, run_to_end
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run_ends import set_run_end
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._step_objects import build_run_prefix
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
        store = self._store
        record = _read_record(store, run_id)
        if record.status.is_terminal:
            return
        try:
            stored = load_stored_run(record, self._object_store)
            _run_stored(stored, store, self._object_store, recorder)
        except StepNotRecordedError:
            raise
        except Exception as fault:
            # An escape would leave the run queued or running for good.
            _record_fault(store, record, fault)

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
        prefix = ObjectKey(build_run_prefix(run_id))
        for key in list(self._object_store.iterate_keys_under(prefix)):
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
    outputs = stored.build_outputs(object_store)
    previews = stored.build_previews(object_store)
    module = EngineModule(stored.load_entry_function(), stored.build_condition_names())
    run_to_end(
        EngineRun(
            run_id,
            recorder,
            report,
            outputs,
            previews,
            module,
            stored.values,
            stored.solve_params,
        )
    )
    set_run_end(run_id, report.ended.exception())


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
