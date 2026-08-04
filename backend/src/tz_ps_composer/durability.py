"""Whether solves run durably, and the wiring that makes them so.

The section is declared here rather than in ``tz_ps_durable_runner``, which owns
it conceptually: that package is an optional extra, so importing it to read the
flag would defeat the flag. The imports inside ``build_durable_runner`` load only
once durability is actually switched on. This is also the only module allowed to
know where DBOS keeps its checkpoints.
"""

from __future__ import annotations

from typing import ClassVar

from tz_ps_datawarehouse import DurableJobStore, InMemoryResultStore, StorageConfig
from tz_ps_models import Config
from tz_ps_runner import Runner, SolverRegistry

WORKFLOWS_DATABASE = "dbos"


def workflows_url(storage: StorageConfig) -> str:
    """Where DBOS checkpoints workflows: its own database under the shared state
    directory, so its row garbage collection cannot reach the job records."""
    return f"sqlite:///{storage.state_path() / f'{WORKFLOWS_DATABASE}.sqlite'}"


class DurabilityConfig(Config):
    key: ClassVar[str] = "durable"

    enabled: bool = False


def build_durable_runner(
    storage: StorageConfig, jobs: DurableJobStore, solvers: SolverRegistry
) -> Runner:
    """A Runner whose interrupted solves are re-run, or forked onto the current code,
    when the process comes back. The job store is already durable on its own; this
    adds durable *execution* over it."""
    from tz_ps_durable_runner.executor import DbosExecutor
    from tz_ps_durable_runner.reconcile import reconcile_jobs
    from tz_ps_durable_runner.runtime import launch

    runner = Runner(
        job_store=jobs,
        result_store=InMemoryResultStore(),
        solvers=solvers,
        executor=DbosExecutor(jobs),
    )
    # Launched after the Runner exists: the workflow calls the worker it owns.
    launch(workflows_url(storage), runner.worker)
    reconcile_jobs(jobs)
    return runner
