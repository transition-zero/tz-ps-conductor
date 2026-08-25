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
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry


@dataclass(frozen=True)
class DurableRunnerRequest:
    storage: StorageConfig
    runs: DurableRunStore
    networks: NetworkWarehouse
    solvers: SolverRegistry
    config: DurableConfig


def start_durable_runner(request: DurableRunnerRequest) -> Runner:
    """Starting also fails whatever the previous process left with no workflow to run
    it, which is what a bump of the pinned application version leaves behind."""
    runner = Runner(
        run_store=request.runs,
        networks=request.networks,
        solvers=request.solvers,
        executor=DbosExecutor(
            request.runs,
            request.config.retry_policy(),
            request.config.storage_retry_policy(),
        ),
        handover=HandoverSpace(request.storage.handover_path(), request.storage.duckdb_limits()),
    )
    launch(
        DurableRuntime(
            system_database_url=workflows_url(request.storage),
            work=runner.worker,
            completion=runner,
            config=request.config,
        )
    )
    fail_stranded_jobs(request.runs, runner)
    return runner


def stop_durable_runner() -> None:
    shutdown()
