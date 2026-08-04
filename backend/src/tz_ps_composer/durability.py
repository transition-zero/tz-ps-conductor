"""Whether solves run durably, and the wiring that makes them so.

The section is declared here rather than in ``tz_ps_durable_runner``, which owns
it conceptually: that package is an optional extra, so importing it to read the
flag would defeat the flag. The imports inside ``build_durable_runner`` load only
once durability is actually switched on; the one at module scope is
``TYPE_CHECKING``-only, so it costs nothing at runtime.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, ClassVar

from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import Config
from tz_ps_runner import Runner, SolverRegistry

if TYPE_CHECKING:
    from tz_ps_durable_runner import DurableJobStore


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

    runner = Runner(solvers=solvers, job_store=jobs, executor=DbosExecutor(jobs))
    # Launched after the Runner exists: the workflow calls the worker it owns.
    launch(storage.workflows_url, runner.worker)
    reconcile_jobs(jobs)
    return runner
