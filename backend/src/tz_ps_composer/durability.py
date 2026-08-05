"""Whether solves run durably, and the wiring that makes them so.

The section is declared here rather than in ``tz_ps_durable_runner``, which owns
it conceptually: that package is an optional extra, so importing it to read the
flag would defeat the flag. The imports inside the functions below load only once
durability is actually switched on. This is also the only module allowed to know
where DBOS keeps its checkpoints.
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
    """Starting also re-dispatches whatever the previous process left mid-flight, and
    records a failure against the jobs that cannot be re-run."""
    from tz_ps_durable_runner import DbosExecutor, launch, reconcile_jobs

    runner = Runner(
        job_store=jobs,
        result_store=InMemoryResultStore(),
        solvers=solvers,
        executor=DbosExecutor(jobs),
    )
    launch(workflows_url(storage), runner.worker)
    reconcile_jobs(jobs, runner)
    return runner


def stop_durable_runner() -> None:
    from tz_ps_durable_runner import shutdown

    shutdown()
