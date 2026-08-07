"""The ``durable`` section is declared here rather than in ``tz_ps_durable_runner``,
which owns it conceptually: that package is an optional extra, so importing it to
read the flag would defeat the flag. The imports inside the functions below load
only once durability is actually switched on.
"""

from __future__ import annotations

from typing import ClassVar

from tz_ps_datawarehouse import DurableJobStore, InMemoryResultStore, StorageConfig
from tz_ps_models import Config
from tz_ps_runner import Runner, SolverRegistry

WORKFLOWS_DATABASE = "dbos"


def workflows_url(storage: StorageConfig) -> str:
    """DBOS gets its own database under the shared state directory, so its row
    garbage collection cannot reach the job records."""
    return storage.url_for(WORKFLOWS_DATABASE)


class DurabilityConfig(Config):
    key: ClassVar[str] = "durable"

    enabled: bool = False


def start_durable_runner(
    storage: StorageConfig, jobs: DurableJobStore, solvers: SolverRegistry
) -> Runner:
    """Starting also fails whatever the previous process left with no workflow to
    run it."""
    from tz_ps_durable_runner import (
        DbosExecutor,
        DurableConfig,
        DurableRuntime,
        fail_stranded_jobs,
        launch,
    )

    runner = Runner(
        job_store=jobs,
        result_store=InMemoryResultStore(),
        solvers=solvers,
        executor=DbosExecutor(jobs),
    )
    launch(
        DurableRuntime(
            system_database_url=workflows_url(storage),
            work=runner.worker,
            completion=runner,
            config=DurableConfig(),
        )
    )
    fail_stranded_jobs(jobs, runner)
    return runner


def stop_durable_runner() -> None:
    from tz_ps_durable_runner import shutdown

    shutdown()
