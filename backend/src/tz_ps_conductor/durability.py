from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse import (
    DurableRunStore,
    ExecutorHeartbeatStore,
    ExportStore,
    ImportStore,
    StorageConfig,
    Warehouse,
    WorkflowRunStore,
)
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    discard_networks_of_cancelled_imports,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
    submit_stranded_exports,
    submit_stranded_imports,
)
from tz_ps_ports import (
    ExportSteps,
    ImportSteps,
    ObjectStore,
    ScheduledJobs,
    WorkflowRuns,
)
from tz_ps_runner import (
    HandoverSpace,
    Runner,
    SolverRegistry,
    discard_orphan_handovers,
)

from tz_ps_conductor.export_space import ExportSpace, discard_ended_export_objects


@dataclass(frozen=True)
class DurableRunnerDependencies:
    storage: StorageConfig
    object_store: ObjectStore
    runs: DurableRunStore
    warehouse: Warehouse
    solvers: SolverRegistry
    handover: HandoverSpace
    config: DurableConfig
    imports: ImportSteps
    import_store: ImportStore
    exports: ExportSteps
    export_store: ExportStore
    export_space: ExportSpace
    workflow_runs: WorkflowRuns | None
    workflow_run_store: WorkflowRunStore
    heartbeats: ExecutorHeartbeatStore
    scheduled_jobs: tuple[ScheduledJobs, ...] = ()


def start_durable_runner(
    dependencies: DurableRunnerDependencies, *, submits_the_jobs_due_at_start: bool = True
) -> Runner:
    """Starting also fails whatever jobs the previous process left with no workflow to
    run them, which is what a bump of the pinned application version leaves behind,
    submits again the imports and exports it stopped before enqueueing, fails those whose
    workflow ended without an outcome, and deletes the network a cancelled import saved and
    its outcome step did not delete. Before any of that it deletes what each ended export
    left in the object store, its file included."""
    runner = Runner(
        run_store=dependencies.runs,
        networks=dependencies.warehouse.networks,
        projects=dependencies.warehouse.projects,
        solvers=dependencies.solvers,
        executor=DbosExecutor(
            dependencies.runs,
            dependencies.config.retry_policy,
            dependencies.config.storage_retry_policy,
        ),
        handover=dependencies.handover,
    )
    discard_ended_export_objects(dependencies.export_space, dependencies.export_store)
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(dependencies.storage),
            work=runner.worker,
            config=dependencies.config,
            heartbeats=dependencies.heartbeats,
            workflow_run_store=dependencies.workflow_run_store,
            imports=dependencies.imports,
            exports=dependencies.exports,
            workflow_runs=dependencies.workflow_runs,
            scheduled_jobs=dependencies.scheduled_jobs,
            submits_the_jobs_due_at_start=submits_the_jobs_due_at_start,
        )
    )
    mark_stranded_jobs_failed(dependencies.runs, runner)
    submit_stranded_imports(dependencies.import_store, dependencies.imports)
    submit_stranded_exports(dependencies.export_store, dependencies.exports)
    discard_networks_of_cancelled_imports(dependencies.import_store, dependencies.imports)
    discard_orphan_handovers(dependencies.handover, dependencies.runs)
    return runner


def stop_durable_runner() -> None:
    stop_durable_runtime()
