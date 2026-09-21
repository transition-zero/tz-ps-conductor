from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse import (
    DurableRunStore,
    NetworkWarehouse,
    StorageConfig,
)
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    mark_stranded_jobs_failed,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_ports import ObjectStore
from tz_ps_runner import (
    HandoverSpace,
    Runner,
    SolverRegistry,
    discard_orphan_handovers,
)


@dataclass(frozen=True)
class DurableRunnerRequest:
    storage: StorageConfig
    object_store: ObjectStore
    runs: DurableRunStore
    networks: NetworkWarehouse
    solvers: SolverRegistry
    config: DurableConfig


def start_durable_runner(request: DurableRunnerRequest) -> Runner:
    """Starting also fails whatever the previous process left with no workflow to run
    it, which is what a bump of the pinned application version leaves behind."""
    handover = HandoverSpace(request.object_store)
    runner = Runner(
        run_store=request.runs,
        networks=request.networks,
        solvers=request.solvers,
        executor=DbosExecutor(
            request.runs,
            request.config.retry_policy,
            request.config.storage_retry_policy,
        ),
        handover=handover,
    )
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(request.storage),
            work=runner.worker,
            config=request.config,
        )
    )
    mark_stranded_jobs_failed(request.runs, runner)
    discard_orphan_handovers(handover, request.runs)
    return runner


def stop_durable_runner() -> None:
    stop_durable_runtime()
