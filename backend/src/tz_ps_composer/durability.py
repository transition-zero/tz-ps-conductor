from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse import (
    DurableRunStore,
    ExecutorHeartbeatStore,
    ImportStore,
    NetworkWarehouse,
    ProjectWarehouse,
    StorageConfig,
    WorkflowRunStore,
    build_solved_network_writer,
)
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
    submit_stranded_imports,
)
from tz_ps_ports import ImportSteps, ObjectStore, WorkflowRuns
from tz_ps_runner import (
    HandoverSpace,
    Runner,
    SolverRegistry,
    discard_orphan_handovers,
)


@dataclass(frozen=True)
class DurableRunnerDependencies:
    storage: StorageConfig
    object_store: ObjectStore
    runs: DurableRunStore
    networks: NetworkWarehouse
    projects: ProjectWarehouse
    solvers: SolverRegistry
    config: DurableConfig
    imports: ImportSteps
    import_store: ImportStore
    workflow_runs: WorkflowRuns | None
    workflow_run_store: WorkflowRunStore
    heartbeats: ExecutorHeartbeatStore


def start_durable_runner(dependencies: DurableRunnerDependencies) -> Runner:
    """Starting also fails whatever jobs the previous process left with no workflow to
    run them, which is what a bump of the pinned application version leaves behind,
    submits again the imports it stopped before enqueueing, and fails those whose workflow
    ended without an outcome."""
    handover = HandoverSpace(
        dependencies.object_store, build_solved_network_writer(dependencies.storage)
    )
    runner = Runner(
        run_store=dependencies.runs,
        networks=dependencies.networks,
        projects=dependencies.projects,
        solvers=dependencies.solvers,
        executor=DbosExecutor(
            dependencies.runs,
            dependencies.config.retry_policy,
            dependencies.config.storage_retry_policy,
        ),
        handover=handover,
    )
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(dependencies.storage),
            work=runner.worker,
            config=dependencies.config,
            heartbeats=dependencies.heartbeats,
            workflow_run_store=dependencies.workflow_run_store,
            imports=dependencies.imports,
            workflow_runs=dependencies.workflow_runs,
        )
    )
    mark_stranded_jobs_failed(dependencies.runs, runner)
    submit_stranded_imports(dependencies.import_store, dependencies.imports)
    discard_orphan_handovers(handover, dependencies.runs)
    return runner


def stop_durable_runner() -> None:
    stop_durable_runtime()
