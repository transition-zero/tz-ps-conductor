from __future__ import annotations

import logging
from dataclasses import dataclass

from tz_ps_datawarehouse import (
    DurableRunStore,
    ExecutorHeartbeatStore,
    ExportStore,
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
    ExecutorMark,
    build_workflows_url,
    discard_networks_of_cancelled_imports,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
    submit_figures_backfill,
    submit_measures_backfill,
    submit_stranded_exports,
    submit_stranded_imports,
)
from tz_ps_ports import (
    ExportSteps,
    FiguresSteps,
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
    start_solves_in_this_process,
    stop_solves_in_this_process,
)

from tz_ps_conductor.export_space import ExportSpace, discard_ended_export_objects
from tz_ps_conductor.measures_backfill import MeasuresBackfill

logger = logging.getLogger(__name__)

# How long the stop waits for the solve step of each job to leave. A solve process ends well
# inside it. A step that still writes its input after it keeps the beat, and the next process
# then waits the take-over limit.
_SOLVE_STOP_SECONDS = 5.0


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
    exports: ExportSteps
    export_store: ExportStore
    export_space: ExportSpace
    workflow_runs: WorkflowRuns | None
    workflow_run_store: WorkflowRunStore
    heartbeats: ExecutorHeartbeatStore
    figures: FiguresSteps | None = None
    """The figures filling job, which gives each stored version the figures its framework
    provides and its write could not work out."""
    scheduled_jobs: ScheduledJobs | None = None
    executor_mark: ExecutorMark | None = None


def start_durable_runner(
    dependencies: DurableRunnerDependencies, *, submits_the_backfills: bool = True
) -> Runner:
    """Starting also fails whatever jobs the previous process left with no workflow to
    run them, which is what a bump of the pinned application version leaves behind,
    submits again the imports and exports it stopped before enqueueing, fails those whose
    workflow ended without an outcome, and deletes the network a cancelled import saved and
    its outcome step did not delete. Before any of that it deletes what each ended export
    left in the object store, its file included. It then queues the measures backfill, which
    gives each run the measures its framework declares and its version lacks, and the
    figures backfill, which gives each version the figures its write could not work out,
    unless ``submits_the_backfills`` is False: a caller that waits on one submits its own,
    since a second one queued behind the start-up's finds nothing left to do."""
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
            measures=MeasuresBackfill(runner, dependencies.solvers, handover),
            figures=dependencies.figures,
            scheduled_jobs=dependencies.scheduled_jobs,
            executor_mark=dependencies.executor_mark,
        )
    )
    mark_stranded_jobs_failed(dependencies.runs, runner)
    submit_stranded_imports(dependencies.import_store, dependencies.imports)
    submit_stranded_exports(dependencies.export_store, dependencies.exports)
    discard_networks_of_cancelled_imports(dependencies.import_store, dependencies.imports)
    discard_orphan_handovers(handover, dependencies.runs)
    if submits_the_backfills:
        _submit_the_measures_backfill(dependencies.networks)
        _submit_the_figures_job(dependencies.figures)
    return runner


def _submit_the_measures_backfill(networks: NetworkWarehouse) -> None:
    if not networks.keeps_run_values:
        return
    try:
        submit_measures_backfill()
    except Exception:
        # The backfill must not stop the server from starting; the next start-up queues it.
        logger.exception("could not queue the measures backfill")


def _submit_the_figures_job(figures: FiguresSteps | None) -> None:
    if figures is None:
        return
    try:
        submit_figures_backfill()
    except Exception:
        # As the measures backfill: a job must not stop the server from starting.
        logger.exception("could not queue the figures filling job")


def stop_durable_runner() -> None:
    """The solves stop first: the runtime discards its beat only when no workflow still runs
    here, and the next process continues at once only the work of an executor with no beat.
    The solves start again after the stop, because a process that goes on, such as a
    notebook, can start a runner again."""
    for job_id in stop_solves_in_this_process(_SOLVE_STOP_SECONDS):
        logger.warning("the solve of job %r still runs after the stop of its process", job_id)
    try:
        stop_durable_runtime()
    finally:
        start_solves_in_this_process()
