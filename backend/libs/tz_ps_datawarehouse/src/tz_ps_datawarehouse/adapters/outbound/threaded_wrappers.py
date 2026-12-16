from __future__ import annotations

from asyncio import to_thread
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
    SeriesAggregate,
    SeriesAggregates,
    SeriesIndex,
    SeriesSelection,
    UnresolvedReference,
    VersionId,
    VersionInfo,
    View,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.snapshot_weightings import SnapshotWeightings
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse.export_store import ExportStore
from tz_ps_datawarehouse.import_store import ImportStore
from tz_ps_datawarehouse.run_store import (
    DurableRunStore,
    RunFilter,
    RunNameSpan,
    RunRequest,
    RunSubmission,
)
from tz_ps_datawarehouse.view_warehouse import (
    ViewGuard,
    ViewsChange,
    ViewWarehouse,
)
from tz_ps_datawarehouse.warehouse import (
    ComponentsChange,
    ExpressionAggregate,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    SeriesWriteResult,
    VersionContent,
)
from tz_ps_datawarehouse.workflow_warehouse import WorkflowWarehouse


class ThreadedProjectWarehouse:
    def __init__(self, projects: ProjectWarehouse) -> None:
        self._projects = projects

    async def create(self, project: ProjectModel) -> ProjectRecord:
        return await to_thread(self._projects.create, project)

    async def update(self, project: ProjectModel) -> ProjectRecord:
        return await to_thread(self._projects.update, project)

    async def rename(
        self, old: str, new_name: str, *, description: str | None = None
    ) -> ProjectRecord:
        return await to_thread(self._projects.rename, old, new_name, description=description)

    async def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        return await to_thread(self._projects.find_renamed_project, name, as_of=as_of)

    async def get(self, name: str) -> ProjectRecord:
        return await to_thread(self._projects.get, name)

    async def delete(self, name: str, *, cascade: bool = False) -> None:
        await to_thread(self._projects.delete, name, cascade=cascade)

    async def exists(self, name: str) -> bool:
        return await to_thread(self._projects.exists, name)

    async def list_aliases(self) -> list[ProjectAlias]:
        return await to_thread(self._projects.list_aliases)

    async def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        return await to_thread(self._projects.list_network_records, project)

    async def list(self) -> list[ProjectRecord]:
        return await to_thread(self._projects.list)


class ThreadedNetworkWarehouse:
    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks

    @property
    def keeps_history(self) -> bool:
        return self._networks.keeps_history

    @property
    def keeps_run_values(self) -> bool:
        return self._networks.keeps_run_values

    @property
    def has_unique_version_ids(self) -> bool:
        return self._networks.has_unique_version_ids

    async def add(
        self,
        network: NetworkModel,
        title: str,
        *,
        description: str = "",
        copied_from: CopiedFrom | None = None,
        authoring_import_id: str | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> VersionInfo:
        return await to_thread(
            self._networks.add,
            network,
            title,
            description=description,
            copied_from=copied_from,
            authoring_import_id=authoring_import_id,
            authoring_step=authoring_step,
        )

    async def update(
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
        return await to_thread(
            self._networks.update,
            key,
            content,
            title,
            status=status,
            description=description,
            parent_version_id=parent_version_id,
            expected_version_id=expected_version_id,
            restored_from=restored_from,
        )

    async def write_series(
        self,
        key: NetworkKey,
        change: SeriesChange,
        title: str,
        *,
        components_change: ComponentsChange | None = None,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> SeriesWriteResult:
        return await to_thread(
            self._networks.write_series,
            key,
            change,
            title,
            components_change=components_change,
            description=description,
            expected_version_id=expected_version_id,
        )

    async def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        await to_thread(self._networks.write_handover, key, handover, version_id)

    async def write_input_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return await to_thread(
            self._networks.write_input_series,
            key,
            target,
            version_id=version_id,
            selection=selection,
        )

    async def get_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        return await to_thread(self._networks.get_series_index, key, version_id=version_id)

    async def read_series_aggregates(
        self,
        key: NetworkKey,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesAggregates:
        return await to_thread(
            self._networks.read_series_aggregates,
            key,
            aggregates,
            version_id=version_id,
            selection=selection,
        )

    async def read_expression_aggregate(
        self, key: NetworkKey, plan: AggregatePlan, *, version_id: VersionId | None = None
    ) -> ExpressionAggregate:
        return await to_thread(
            self._networks.read_expression_aggregate, key, plan, version_id=version_id
        )

    async def write_output_series(
        self,
        key: NetworkKey,
        target: StoredObject,
        *,
        version_id: VersionId | None = None,
        selection: SeriesSelection | None = None,
    ) -> SeriesIndex:
        return await to_thread(
            self._networks.write_output_series,
            key,
            target,
            version_id=version_id,
            selection=selection,
        )

    async def get_output_series_index(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SeriesIndex:
        return await to_thread(self._networks.get_output_series_index, key, version_id=version_id)

    async def get_document(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | ColumnSelection | None = None,
    ) -> NetworkDocument:
        return await to_thread(
            self._networks.get_document, key, version_id=version_id, components=components
        )

    async def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        return await to_thread(self._networks.get_version, key, version_id=version_id)

    async def build_diff(
        self, network: NetworkModel, *, version_id: VersionId | None = None
    ) -> NetworkDiff:
        return await to_thread(self._networks.build_diff, network, version_id=version_id)

    async def get_record(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkRecord:
        return await to_thread(self._networks.get_record, key, version_id=version_id)

    async def list_unresolved_references(
        self,
        key: NetworkKey,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        return await to_thread(
            self._networks.list_unresolved_references,
            key,
            version_id=version_id,
            strength=strength,
        )

    async def list_held_component_keys(
        self,
        key: NetworkKey,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        return await to_thread(
            self._networks.list_held_component_keys, key, keys, version_id=version_id
        )

    async def read_snapshot_weightings(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> SnapshotWeightings:
        return await to_thread(self._networks.read_snapshot_weightings, key, version_id=version_id)

    async def list_run_value_names(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[RunValueName]:
        return await to_thread(self._networks.list_run_value_names, key, version_id=version_id)

    async def read_run_values(
        self, key: NetworkKey, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        return await to_thread(self._networks.read_run_values, key, query, version_id=version_id)

    async def update_run_values(
        self, key: NetworkKey, run_values: StoredObject, *, version_id: VersionId
    ) -> None:
        await to_thread(self._networks.update_run_values, key, run_values, version_id=version_id)

    async def write_figures(
        self, key: NetworkKey, figures: Mapping[str, str], *, version_id: VersionId
    ) -> None:
        await to_thread(self._networks.write_figures, key, figures, version_id=version_id)

    async def read_run_values_revision(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> str:
        return await to_thread(self._networks.read_run_values_revision, key, version_id=version_id)

    async def write_query_answers(
        self,
        key: NetworkKey,
        answers: Mapping[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        await to_thread(
            self._networks.write_query_answers,
            key,
            answers,
            version_id=version_id,
            expected_run_values=expected_run_values,
        )

    async def find_query_answer(
        self, key: NetworkKey, digest: str, *, version_id: VersionId
    ) -> str | None:
        return await to_thread(self._networks.find_query_answer, key, digest, version_id=version_id)

    async def record_measure_failures(
        self, key: NetworkKey, failures: Sequence[MeasureFailure], *, version_id: VersionId
    ) -> None:
        await to_thread(
            self._networks.record_measure_failures, key, failures, version_id=version_id
        )

    async def list_measure_failures(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> list[MeasureFailure]:
        return await to_thread(self._networks.list_measure_failures, key, version_id=version_id)

    async def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        return await to_thread(
            self._networks.list_versions,
            key,
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    async def rename(
        self, key: NetworkKey, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        return await to_thread(
            self._networks.rename, key, new_name, expected_version_id=expected_version_id
        )

    async def delete(
        self,
        key: NetworkKey,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        return await to_thread(
            self._networks.delete,
            key,
            expected_version_id=expected_version_id,
            expected_import_id=expected_import_id,
        )

    async def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        await to_thread(self._networks.delete_version, key, version_id)

    async def exists(self, key: NetworkKey) -> bool:
        return await to_thread(self._networks.exists, key)

    async def list_aliases(self) -> list[NetworkAlias]:
        return await to_thread(self._networks.list_aliases)

    async def list_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        return await to_thread(
            self._networks.list_summaries,
            order,
            project=project,
            search=search,
            limit=limit,
            offset=offset,
        )

    async def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        return await to_thread(self._networks.list, project)


class ThreadedDurableRunStore:
    def __init__(self, store: DurableRunStore) -> None:
        self._store = store

    async def submit(
        self, request: RunRequest, *, idempotency_key: str | None = None
    ) -> RunSubmission:
        return await to_thread(self._store.submit, request, idempotency_key=idempotency_key)

    async def get(self, run_id: str) -> Run:
        return await to_thread(self._store.get, run_id)

    async def find_run_by_idempotency_key(self, idempotency_key: str) -> Run | None:
        return await to_thread(self._store.find_run_by_idempotency_key, idempotency_key)

    async def get_view(self, run_id: str) -> RunView:
        return await to_thread(self._store.get_view, run_id)

    async def exists(self, run_id: str) -> bool:
        return await to_thread(self._store.exists, run_id)

    async def create_job(self, run_id: str) -> str:
        return await to_thread(self._store.create_job, run_id)

    async def get_job(self, job_id: str) -> Job:
        return await to_thread(self._store.get_job, job_id)

    async def has_job(self, job_id: str) -> bool:
        return await to_thread(self._store.has_job, job_id)

    async def get_latest_job(self, run_id: str) -> Job:
        return await to_thread(self._store.get_latest_job, run_id)

    async def mark_running(self, job_id: str) -> JobStatus:
        return await to_thread(self._store.mark_running, job_id)

    async def mark_publishing(self, job_id: str) -> JobStatus:
        return await to_thread(self._store.mark_publishing, job_id)

    async def mark_cancelled(self, job_id: str) -> JobStatus:
        return await to_thread(self._store.mark_cancelled, job_id)

    async def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        return await to_thread(
            self._store.record_outcome,
            job_id,
            outcome,
            output_version_id=output_version_id,
            measurements=measurements,
        )

    async def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        await to_thread(self._store.append_log, job_id, attempt, lines)

    async def restart_log(self, job_id: str, attempt: int) -> None:
        await to_thread(self._store.restart_log, job_id, attempt)

    async def read_log(
        self,
        run_id: str,
        *,
        after: int | None = None,
        limit: int,
        attempt: JobAttempt | None = None,
    ) -> RunLog:
        return await to_thread(
            self._store.read_log, run_id, after=after, limit=limit, attempt=attempt
        )

    async def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        return await to_thread(self._store.record_dispatch, job_id, workflow_id)

    async def read_latest_runs(
        self, spans_by_network: Mapping[NetworkKey, Sequence[RunNameSpan]]
    ) -> dict[NetworkKey, RunView]:
        return await to_thread(self._store.read_latest_runs, spans_by_network)

    async def list_pending_dispatches(self) -> list[Job]:
        return await to_thread(self._store.list_pending_dispatches)

    async def list_jobs(self, run_id: str | None = None) -> list[Job]:
        return await to_thread(self._store.list_jobs, run_id)

    async def list(
        self, filter: RunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[RunView]:
        return await to_thread(self._store.list, filter, offset=offset, limit=limit)

    async def read_count(self, filter: RunFilter | None = None) -> int:
        return await to_thread(self._store.read_count, filter)


class ThreadedImportStore:
    def __init__(self, store: ImportStore) -> None:
        self._store = store

    async def submit(self, request: ImportRequest) -> NetworkImport:
        return await to_thread(self._store.submit, request)

    async def get(self, import_id: str) -> NetworkImport:
        return await to_thread(self._store.get, import_id)

    async def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        return await to_thread(self._store.record_dispatch, import_id, workflow_id)

    async def record_redispatch(
        self, import_id: str, held_by: str, workflow_id: str
    ) -> RecordResult:
        return await to_thread(self._store.record_redispatch, import_id, held_by, workflow_id)

    async def list_pending_dispatches(self) -> list[NetworkImport]:
        return await to_thread(self._store.list_pending_dispatches)

    async def list_cancelled_to_clean_up(self) -> list[NetworkImport]:
        return await to_thread(self._store.list_cancelled_to_clean_up)

    async def mark_running(self, import_id: str) -> ImportStatus:
        return await to_thread(self._store.mark_running, import_id)

    async def mark_saving(self, import_id: str) -> ImportStatus:
        return await to_thread(self._store.mark_saving, import_id)

    async def mark_cancelled(self, import_id: str) -> ImportStatus:
        return await to_thread(self._store.mark_cancelled, import_id)

    async def mark_cleaned_up(self, import_id: str) -> None:
        await to_thread(self._store.mark_cleaned_up, import_id)

    async def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        return await to_thread(self._store.record_outcome, import_id, outcome)


class ThreadedExportStore:
    def __init__(self, store: ExportStore) -> None:
        self._store = store

    async def submit(self, request: ExportRequest) -> NetworkExport:
        return await to_thread(self._store.submit, request)

    async def get(self, export_id: str) -> NetworkExport:
        return await to_thread(self._store.get, export_id)

    async def has_export(self, export_id: str) -> bool:
        return await to_thread(self._store.has_export, export_id)

    async def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult:
        return await to_thread(self._store.record_dispatch, export_id, workflow_id)

    async def record_redispatch(
        self, export_id: str, held_by: str, workflow_id: str
    ) -> RecordResult:
        return await to_thread(self._store.record_redispatch, export_id, held_by, workflow_id)

    async def list_pending_dispatches(self) -> list[NetworkExport]:
        return await to_thread(self._store.list_pending_dispatches)

    async def mark_running(self, export_id: str) -> ExportStatus:
        return await to_thread(self._store.mark_running, export_id)

    async def mark_cancelled(self, export_id: str) -> ExportStatus:
        return await to_thread(self._store.mark_cancelled, export_id)

    async def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult:
        return await to_thread(self._store.record_outcome, export_id, outcome)


class ThreadedViewWarehouse:
    def __init__(self, views: ViewWarehouse) -> None:
        self._views = views

    async def find(self, key: NetworkKey) -> Sequence[View] | None:
        return await to_thread(self._views.find, key)

    async def save(
        self,
        key: NetworkKey,
        change: ViewsChange,
        *,
        seed: Sequence[View],
        guard: ViewGuard | None = None,
    ) -> Sequence[View]:
        return await to_thread(self._views.save, key, change, seed=seed, guard=guard)


class ThreadedWorkflowWarehouse:
    def __init__(self, workflows: WorkflowWarehouse) -> None:
        self._workflows = workflows

    async def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> WorkflowRecord:
        return await to_thread(self._workflows.add, workflow, copied_from=copied_from)

    async def save(
        self,
        workflow: WorkflowSave,
        *,
        expected_version_id: VersionId,
        moved_from: str | None = None,
    ) -> WorkflowRecord:
        return await to_thread(
            self._workflows.save,
            workflow,
            expected_version_id=expected_version_id,
            moved_from=moved_from,
        )

    async def get(
        self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST
    ) -> WorkflowRecord:
        return await to_thread(self._workflows.get, key, version_id=version_id)

    async def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> str:
        return await to_thread(self._workflows.read_code, key, version_id=version_id)

    async def exists(self, key: WorkflowKey) -> bool:
        return await to_thread(self._workflows.exists, key)

    async def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        return await to_thread(self._workflows.list, project)

    async def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        return await to_thread(self._workflows.list_versions, key)

    async def delete(self, key: WorkflowKey) -> None:
        await to_thread(self._workflows.delete, key)

    async def rename(
        self, key: WorkflowKey, new_name: str, *, expected_version_id: VersionId
    ) -> WorkflowRecord:
        return await to_thread(
            self._workflows.rename, key, new_name, expected_version_id=expected_version_id
        )

    async def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        return await to_thread(
            self._workflows.restore_version,
            key,
            version_id,
            expected_version_id=expected_version_id,
            title=title,
        )
