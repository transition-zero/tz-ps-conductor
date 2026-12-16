from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from datetime import datetime

from tz_ps_expression_sql import AggregatePlan
from tz_ps_models import (
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentSelection,
    CopiedFrom,
    ExportOutcome,
    ExportRequest,
    ExportStatus,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    Job,
    JobAttempt,
    JobStatus,
    LogLine,
    MeasureFailure,
    NetworkAlias,
    NetworkDiff,
    NetworkDocument,
    NetworkExport,
    NetworkImport,
    NetworkKey,
    NetworkModel,
    NetworkOrder,
    NetworkRecord,
    NetworkStatus,
    NetworkSummaryPage,
    NetworkVersion,
    Outcome,
    ProjectAlias,
    ProjectModel,
    ProjectRecord,
    RecordResult,
    Run,
    RunLog,
    RunMeasurements,
    RunValueName,
    RunValuesQuery,
    RunValueTable,
    RunView,
    SavedStepOutput,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIndex,
    SeriesSelection,
    StepRecord,
    UnresolvedReference,
    VersionId,
    VersionInfo,
    View,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    WorkflowSave,
    WorkflowVersionInfo,
)
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.snapshot_weightings import SnapshotWeightings
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.export_store import AsyncExportStore
from tz_ps_datawarehouse.heartbeat_store import AsyncExecutorHeartbeatStore
from tz_ps_datawarehouse.import_store import AsyncImportStore
from tz_ps_datawarehouse.run_store import (
    AsyncDurableRunStore,
    RunFilter,
    RunNameSpan,
    RunRequest,
    RunSubmission,
)
from tz_ps_datawarehouse.view_warehouse import (
    AsyncViewWarehouse,
    ViewGuard,
    ViewsChange,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkWarehouse,
    AsyncProjectWarehouse,
    ComponentsChange,
    ExpressionAggregate,
    SeriesChange,
    SeriesWriteResult,
    VersionContent,
)
from tz_ps_datawarehouse.workflow_run_store import (
    AsyncWorkflowRunStore,
    SavedStepOutputFilter,
    WorkflowRunFilter,
)
from tz_ps_datawarehouse.workflow_warehouse import AsyncWorkflowWarehouse


class SyncProjectWarehouse:
    def __init__(self, projects: AsyncProjectWarehouse, loop_thread: EventLoopThread) -> None:
        self._projects = projects
        self._loop_thread = loop_thread

    def create(self, project: ProjectModel) -> ProjectRecord:
        return self._loop_thread.run_until_complete(self._projects.create(project))

    def update(self, project: ProjectModel) -> ProjectRecord:
        return self._loop_thread.run_until_complete(self._projects.update(project))

    def rename(self, old: str, new_name: str, *, description: str | None = None) -> ProjectRecord:
        return self._loop_thread.run_until_complete(
            self._projects.rename(old, new_name, description=description)
        )

    def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        return self._loop_thread.run_until_complete(
            self._projects.find_renamed_project(name, as_of=as_of)
        )

    def get(self, name: str) -> ProjectRecord:
        return self._loop_thread.run_until_complete(self._projects.get(name))

    def delete(self, name: str, *, cascade: bool = False) -> None:
        self._loop_thread.run_until_complete(self._projects.delete(name, cascade=cascade))

    def exists(self, name: str) -> bool:
        return self._loop_thread.run_until_complete(self._projects.exists(name))

    def list_aliases(self) -> list[ProjectAlias]:
        return self._loop_thread.run_until_complete(self._projects.list_aliases())

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        return self._loop_thread.run_until_complete(self._projects.list_network_records(project))

    def list(self) -> list[ProjectRecord]:
        return self._loop_thread.run_until_complete(self._projects.list())


class SyncNetworkWarehouse:
    def __init__(self, networks: AsyncNetworkWarehouse, loop_thread: EventLoopThread) -> None:
        self._networks = networks
        self._loop_thread = loop_thread

    @property
    def keeps_history(self) -> bool:
        return self._networks.keeps_history

    @property
    def keeps_run_values(self) -> bool:
        return self._networks.keeps_run_values

    @property
    def has_unique_version_ids(self) -> bool:
        return self._networks.has_unique_version_ids

    def add(
        self,
        network: NetworkModel,
        title: str,
        *,
        description: str = "",
        copied_from: CopiedFrom | None = None,
        authoring_import_id: str | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> VersionInfo:
        return self._loop_thread.run_until_complete(
            self._networks.add(
                network,
                title,
                description=description,
                copied_from=copied_from,
                authoring_import_id=authoring_import_id,
                authoring_step=authoring_step,
            )
        )

    def update(
        self,
        key: NetworkKey,
        content: VersionContent,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
        restored_from: VersionId | None = None,
    ) -> VersionInfo:
        return self._loop_thread.run_until_complete(
            self._networks.update(
                key,
                content,
                title,
                status=status,
                description=description,
                parent_version_id=parent_version_id,
                expected_version_id=expected_version_id,
                restored_from=restored_from,
            )
        )

    def write_series(
        self,
        key: NetworkKey,
        change: SeriesChange,
        title: str,
        *,
        components_change: ComponentsChange | None = None,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> SeriesWriteResult:
        return self._loop_thread.run_until_complete(
            self._networks.write_series(
                key,
                change,
                title,
                components_change=components_change,
                description=description,
                expected_version_id=expected_version_id,
            )
        )

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        self._loop_thread.run_until_complete(
            self._networks.write_handover(key, handover, version_id)
        )

    def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return self._loop_thread.run_until_complete(
            self._networks.write_input_series(
                key, target, version_id=version_id, selection=selection
            )
        )

    def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        return self._loop_thread.run_until_complete(
            self._networks.get_series_index(key, version_id=version_id)
        )

    def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates:
        return self._loop_thread.run_until_complete(
            self._networks.read_series_aggregates(
                key, aggregates, version_id=version_id, selection=selection
            )
        )

    def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        return self._loop_thread.run_until_complete(
            self._networks.read_expression_aggregate(key, plan, version_id=version_id)
        )

    def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return self._loop_thread.run_until_complete(
            self._networks.write_output_series(
                key, target, version_id=version_id, selection=selection
            )
        )

    def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        return self._loop_thread.run_until_complete(
            self._networks.get_output_series_index(key, version_id=version_id)
        )

    def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument:
        return self._loop_thread.run_until_complete(
            self._networks.get_document(key, version_id=version_id, components=components)
        )

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        return self._loop_thread.run_until_complete(
            self._networks.get_version(key, version_id=version_id)
        )

    def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        return self._loop_thread.run_until_complete(
            self._networks.build_diff(network, version_id=version_id)
        )

    def get_record(self, key: NetworkKey, *, version_id: VersionId | None = None) -> NetworkRecord:
        return self._loop_thread.run_until_complete(
            self._networks.get_record(key, version_id=version_id)
        )

    def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        return self._loop_thread.run_until_complete(
            self._networks.list_unresolved_references(key, version_id=version_id, strength=strength)
        )

    def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        return self._loop_thread.run_until_complete(
            self._networks.list_held_component_keys(key, keys, version_id=version_id)
        )

    def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        return self._loop_thread.run_until_complete(
            self._networks.read_snapshot_weightings(key, version_id=version_id)
        )

    def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        return self._loop_thread.run_until_complete(
            self._networks.list_run_value_names(key, version_id=version_id)
        )

    def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        return self._loop_thread.run_until_complete(
            self._networks.read_run_values(key, query, version_id=version_id)
        )

    def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None:
        self._loop_thread.run_until_complete(
            self._networks.update_run_values(key, run_values, version_id=version_id)
        )

    def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None:
        self._loop_thread.run_until_complete(
            self._networks.write_figures(key, figures, version_id=version_id)
        )

    def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        return self._loop_thread.run_until_complete(
            self._networks.read_run_values_revision(key, version_id=version_id)
        )

    def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        self._loop_thread.run_until_complete(
            self._networks.write_query_answers(
                key, answers, version_id=version_id, expected_run_values=expected_run_values
            )
        )

    def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        return self._loop_thread.run_until_complete(
            self._networks.find_query_answer(key, digest, version_id=version_id)
        )

    def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None:
        self._loop_thread.run_until_complete(
            self._networks.record_measure_failures(key, failures, version_id=version_id)
        )

    def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]:
        return self._loop_thread.run_until_complete(
            self._networks.list_measure_failures(key, version_id=version_id)
        )

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        return self._loop_thread.run_until_complete(
            self._networks.list_versions(
                key,
                solved=solved,
                status=status,
                run_id=run_id,
                parent_version_id=parent_version_id,
            )
        )

    def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        return self._loop_thread.run_until_complete(
            self._networks.rename(key, new_name, expected_version_id=expected_version_id)
        )

    def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        return self._loop_thread.run_until_complete(
            self._networks.delete(
                key, expected_version_id=expected_version_id, expected_import_id=expected_import_id
            )
        )

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        self._loop_thread.run_until_complete(self._networks.delete_version(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        return self._loop_thread.run_until_complete(self._networks.exists(key))

    def list_aliases(self) -> list[NetworkAlias]:
        return self._loop_thread.run_until_complete(self._networks.list_aliases())

    def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        return self._loop_thread.run_until_complete(
            self._networks.list_summaries(
                order, project=project, search=search, limit=limit, offset=offset
            )
        )

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        return self._loop_thread.run_until_complete(self._networks.list(project))


class SyncDurableRunStore:
    def __init__(self, store: AsyncDurableRunStore, loop_thread: EventLoopThread) -> None:
        self._store = store
        self._loop_thread = loop_thread

    def submit(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunSubmission:
        return self._loop_thread.run_until_complete(
            self._store.submit(request, idempotency_key=idempotency_key)
        )

    def get(self, run_id: str) -> Run:
        return self._loop_thread.run_until_complete(self._store.get(run_id))

    def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None:
        return self._loop_thread.run_until_complete(
            self._store.find_run_by_idempotency_key(idempotency_key)
        )

    def get_view(self, run_id: str) -> RunView:
        return self._loop_thread.run_until_complete(self._store.get_view(run_id))

    def exists(self, run_id: str) -> bool:
        return self._loop_thread.run_until_complete(self._store.exists(run_id))

    def create_job(self, run_id: str) -> str:
        return self._loop_thread.run_until_complete(self._store.create_job(run_id))

    def get_job(self, job_id: str) -> Job:
        return self._loop_thread.run_until_complete(self._store.get_job(job_id))

    def has_job(self, job_id: str) -> bool:
        return self._loop_thread.run_until_complete(self._store.has_job(job_id))

    def get_latest_job(self, run_id: str) -> Job:
        return self._loop_thread.run_until_complete(self._store.get_latest_job(run_id))

    def mark_running(self, job_id: str) -> JobStatus:
        return self._loop_thread.run_until_complete(self._store.mark_running(job_id))

    def mark_publishing(self, job_id: str) -> JobStatus:
        return self._loop_thread.run_until_complete(self._store.mark_publishing(job_id))

    def mark_cancelled(self, job_id: str) -> JobStatus:
        return self._loop_thread.run_until_complete(self._store.mark_cancelled(job_id))

    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_outcome(
                job_id, outcome, output_version_id=output_version_id, measurements=measurements
            )
        )

    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        self._loop_thread.run_until_complete(self._store.append_log(job_id, attempt, lines))

    def restart_log(self, job_id: str, attempt: int) -> None:
        self._loop_thread.run_until_complete(self._store.restart_log(job_id, attempt))

    def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog:
        return self._loop_thread.run_until_complete(
            self._store.read_log(run_id, after=after, limit=limit, attempt=attempt)
        )

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_dispatch(job_id, workflow_id)
        )

    def read_latest_runs(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> dict[NetworkKey, RunView]:
        return self._loop_thread.run_until_complete(self._store.read_latest_runs(spans_by_network))

    def list_pending_dispatches(self) -> list[Job]:
        return self._loop_thread.run_until_complete(self._store.list_pending_dispatches())

    def list_jobs(self, run_id: str | None = None) -> list[Job]:
        return self._loop_thread.run_until_complete(self._store.list_jobs(run_id))

    def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        return self._loop_thread.run_until_complete(
            self._store.list(filter, offset=offset, limit=limit)
        )

    def read_count(self, filter: RunFilter | None = None) -> int:
        return self._loop_thread.run_until_complete(self._store.read_count(filter))


class SyncImportStore:
    def __init__(self, store: AsyncImportStore, loop_thread: EventLoopThread) -> None:
        self._store = store
        self._loop_thread = loop_thread

    def submit(self, request: ImportRequest) -> NetworkImport:
        return self._loop_thread.run_until_complete(self._store.submit(request))

    def get(self, import_id: str) -> NetworkImport:
        return self._loop_thread.run_until_complete(self._store.get(import_id))

    def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_dispatch(import_id, workflow_id)
        )

    def record_redispatch(self, import_id: str, held_by: str, workflow_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_redispatch(import_id, held_by, workflow_id)
        )

    def list_pending_dispatches(self) -> list[NetworkImport]:
        return self._loop_thread.run_until_complete(self._store.list_pending_dispatches())

    def list_cancelled_to_clean_up(self) -> list[NetworkImport]:
        return self._loop_thread.run_until_complete(self._store.list_cancelled_to_clean_up())

    def mark_running(self, import_id: str) -> ImportStatus:
        return self._loop_thread.run_until_complete(self._store.mark_running(import_id))

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._loop_thread.run_until_complete(self._store.mark_saving(import_id))

    def mark_cancelled(self, import_id: str) -> ImportStatus:
        return self._loop_thread.run_until_complete(self._store.mark_cancelled(import_id))

    def mark_cleaned_up(self, import_id: str) -> None:
        self._loop_thread.run_until_complete(self._store.mark_cleaned_up(import_id))

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        return self._loop_thread.run_until_complete(self._store.record_outcome(import_id, outcome))


class SyncExportStore:
    def __init__(self, store: AsyncExportStore, loop_thread: EventLoopThread) -> None:
        self._store = store
        self._loop_thread = loop_thread

    def submit(self, request: ExportRequest) -> NetworkExport:
        return self._loop_thread.run_until_complete(self._store.submit(request))

    def get(self, export_id: str) -> NetworkExport:
        return self._loop_thread.run_until_complete(self._store.get(export_id))

    def has_export(self, export_id: str) -> bool:
        return self._loop_thread.run_until_complete(self._store.has_export(export_id))

    def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_dispatch(export_id, workflow_id)
        )

    def record_redispatch(self, export_id: str, held_by: str, workflow_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_redispatch(export_id, held_by, workflow_id)
        )

    def list_pending_dispatches(self) -> list[NetworkExport]:
        return self._loop_thread.run_until_complete(self._store.list_pending_dispatches())

    def mark_running(self, export_id: str) -> ExportStatus:
        return self._loop_thread.run_until_complete(self._store.mark_running(export_id))

    def mark_cancelled(self, export_id: str) -> ExportStatus:
        return self._loop_thread.run_until_complete(self._store.mark_cancelled(export_id))

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult:
        return self._loop_thread.run_until_complete(self._store.record_outcome(export_id, outcome))


class SyncWorkflowRunStore:
    def __init__(self, store: AsyncWorkflowRunStore, loop_thread: EventLoopThread) -> None:
        self._store = store
        self._loop_thread = loop_thread

    def create(
        self,
        run_id: str,
        request: WorkflowRunRequest,
        *,
        executor_id: str,
        idempotency_key: str | None = None,
    ) -> WorkflowRunRecord:
        return self._loop_thread.run_until_complete(
            self._store.create(
                run_id, request, executor_id=executor_id, idempotency_key=idempotency_key
            )
        )

    def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        return self._loop_thread.run_until_complete(
            self._store.find_by_idempotency_key(idempotency_key)
        )

    def get(self, run_id: str) -> WorkflowRunRecord:
        return self._loop_thread.run_until_complete(self._store.get(run_id))

    def list_steps(self, run_id: str) -> list[StepRecord]:
        return self._loop_thread.run_until_complete(self._store.list_steps(run_id))

    def mark_running(self, run_id: str) -> WorkflowRunStatus:
        return self._loop_thread.run_until_complete(self._store.mark_running(run_id))

    def record_steps(self, run_id: str, steps: Sequence[StepRecord]) -> RecordResult:
        return self._loop_thread.run_until_complete(self._store.record_steps(run_id, steps))

    def list_unowned_runs(self, since: float) -> list[WorkflowRunRecord]:
        return self._loop_thread.run_until_complete(self._store.list_unowned_runs(since))

    def record_takeover(self, run_id: str, held_by: str | None, executor_id: str) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_takeover(run_id, held_by, executor_id)
        )

    def record_note(self, run_id: str, held_by: str | None, note: str) -> RecordResult:
        return self._loop_thread.run_until_complete(self._store.record_note(run_id, held_by, note))

    def record_cancel(self, run_id: str, since: float) -> RecordResult:
        return self._loop_thread.run_until_complete(self._store.record_cancel(run_id, since))

    def record_outcome(
        self, run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_outcome(run_id, held_by, status, note)
        )

    def record_saved_step_output(self, saved: SavedStepOutput) -> None:
        self._loop_thread.run_until_complete(self._store.record_saved_step_output(saved))

    def list_saved_step_outputs(
        self, filter: SavedStepOutputFilter | None = None
    ) -> list[SavedStepOutput]:
        return self._loop_thread.run_until_complete(self._store.list_saved_step_outputs(filter))

    def record_outputs_used(self, run_id: str, used_at: datetime) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.record_outputs_used(run_id, used_at)
        )

    def list_runs_with_unused_outputs(self, unused_since: datetime) -> list[WorkflowRunRecord]:
        return self._loop_thread.run_until_complete(
            self._store.list_runs_with_unused_outputs(unused_since)
        )

    def mark_outputs_deleted(self, run_id: str, used_at: datetime | None) -> RecordResult:
        return self._loop_thread.run_until_complete(
            self._store.mark_outputs_deleted(run_id, used_at)
        )

    def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]:
        return self._loop_thread.run_until_complete(
            self._store.list(filter, offset=offset, limit=limit)
        )

    def read_count(self, filter: WorkflowRunFilter | None = None) -> int:
        return self._loop_thread.run_until_complete(self._store.read_count(filter))


class SyncExecutorHeartbeatStore:
    def __init__(self, store: AsyncExecutorHeartbeatStore, loop_thread: EventLoopThread) -> None:
        self._store = store
        self._loop_thread = loop_thread

    def record_beat(self, executor_id: str, beat_at: float) -> None:
        self._loop_thread.run_until_complete(self._store.record_beat(executor_id, beat_at))

    def list_live_executor_ids(self, since: float) -> list[str]:
        return self._loop_thread.run_until_complete(self._store.list_live_executor_ids(since))

    def discard_beat(self, executor_id: str) -> None:
        self._loop_thread.run_until_complete(self._store.discard_beat(executor_id))

    def discard_beats_before(self, before: float) -> None:
        self._loop_thread.run_until_complete(self._store.discard_beats_before(before))


class SyncViewWarehouse:
    def __init__(self, views: AsyncViewWarehouse, loop_thread: EventLoopThread) -> None:
        self._views = views
        self._loop_thread = loop_thread

    def find(self, key: NetworkKey) -> Sequence[View] | None:
        return self._loop_thread.run_until_complete(self._views.find(key))

    def save(
        self,
        key: NetworkKey,
        change: ViewsChange,
        *,
        seed: Sequence[View],
        guard: ViewGuard | None = None,
    ) -> Sequence[View]:
        return self._loop_thread.run_until_complete(
            self._views.save(key, change, seed=seed, guard=guard)
        )


class SyncWorkflowWarehouse:
    def __init__(self, workflows: AsyncWorkflowWarehouse, loop_thread: EventLoopThread) -> None:
        self._workflows = workflows
        self._loop_thread = loop_thread

    def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        return self._loop_thread.run_until_complete(
            self._workflows.add(workflow, copied_from=copied_from)
        )

    def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord:
        return self._loop_thread.run_until_complete(
            self._workflows.save(
                workflow, expected_version_id=expected_version_id, moved_from=moved_from
            )
        )

    def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        return self._loop_thread.run_until_complete(self._workflows.get(key, version_id=version_id))

    def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> str:
        return self._loop_thread.run_until_complete(
            self._workflows.read_code(key, version_id=version_id)
        )

    def exists(self, key: WorkflowKey) -> bool:
        return self._loop_thread.run_until_complete(self._workflows.exists(key))

    def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        return self._loop_thread.run_until_complete(self._workflows.list(project))

    def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        return self._loop_thread.run_until_complete(self._workflows.list_versions(key))

    def delete(self, key: WorkflowKey) -> None:
        self._loop_thread.run_until_complete(self._workflows.delete(key))

    def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord:
        return self._loop_thread.run_until_complete(
            self._workflows.rename(key, new_name, expected_version_id=expected_version_id)
        )

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        return self._loop_thread.run_until_complete(
            self._workflows.restore_version(
                key, version_id, expected_version_id=expected_version_id, title=title
            )
        )
