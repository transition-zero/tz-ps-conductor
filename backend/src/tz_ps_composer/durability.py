from __future__ import annotations

import logging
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
    discard_networks_of_cancelled_imports,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
    submit_measures_backfill,
    submit_stranded_imports,
)
from tz_ps_ports import ImportSteps, ObjectStore, ScheduledJobs, WorkflowRuns
from tz_ps_runner import (
    HandoverSpace,
    Runner,
    SolverRegistry,
    discard_orphan_handovers,
)

from tz_ps_composer.measures_backfill import MeasuresBackfill

logger = logging.getLogger(__name__)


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
    scheduled_jobs: ScheduledJobs | None = None


def start_durable_runner(
    dependencies: DurableRunnerDependencies, *, submits_measures_backfill: bool = True
) -> Runner:
    """Starting also fails whatever jobs the previous process left with no workflow to
    run them, which is what a bump of the pinned application version leaves behind,
    submits again the imports it stopped before enqueueing, fails those whose workflow
    ended without an outcome, and deletes the network a cancelled import saved and its
    outcome step did not delete. It then queues the measures backfill, which gives each run
    the measures its framework declares and its version lacks, unless
    ``submits_measures_backfill`` is False: a caller that waits on a backfill submits its
    own, since a second one queued behind the start-up's finds nothing left to do."""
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
            measures=MeasuresBackfill(runner, dependencies.solvers, handover),
            scheduled_jobs=dependencies.scheduled_jobs,
        )
    )
    mark_stranded_jobs_failed(dependencies.runs, runner)
    submit_stranded_imports(dependencies.import_store, dependencies.imports)
    discard_networks_of_cancelled_imports(dependencies.import_store, dependencies.imports)
    discard_orphan_handovers(handover, dependencies.runs)
    if submits_measures_backfill:
        _submit_the_measures_backfill(dependencies.networks)
    return runner


def _submit_the_measures_backfill(networks: NetworkWarehouse) -> None:
    if not networks.keeps_run_values:
        return
    try:
        submit_measures_backfill()
    except Exception:
        # The backfill must not stop the server from starting; the next start-up queues it.
        logger.exception("could not queue the measures backfill")


def stop_durable_runner() -> None:
    stop_durable_runtime()
