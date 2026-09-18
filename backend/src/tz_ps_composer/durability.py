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
    fail_stranded_jobs,
    launch,
    shutdown,
    workflows_url,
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
            request.config.retry_policy(),
            request.config.storage_retry_policy(),
        ),
        handover=handover,
    )
    launch(
        DurableRuntime(
            system_database_url=workflows_url(request.storage),
            work=runner.worker,
            config=request.config,
        )
    )
    fail_stranded_jobs(request.runs, runner)
    discard_orphan_handovers(handover, request.runs)
    return runner


def stop_durable_runner() -> None:
    shutdown()
