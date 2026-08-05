"""Whether solves run durably, and the wiring that makes them so.

The section is declared here rather than in ``tz_ps_durable_runner``, which owns
it conceptually: that package is an optional extra, so importing it to read the
flag would defeat the flag. The imports inside the functions below load only once
durability is actually switched on. This is also the only module allowed to know
where DBOS keeps its checkpoints.
"""

from __future__ import annotations

from typing import ClassVar

from tz_ps_datawarehouse import DurableJobStore, StorageConfig
from tz_ps_models import Config
from tz_ps_ports import Executor
from tz_ps_runner import Runner

WORKFLOWS_DATABASE = "dbos"


def workflows_url(storage: StorageConfig) -> str:
    """DBOS gets its own database under the shared state directory, so its row
    garbage collection cannot reach the job records."""
    return storage.url_for(WORKFLOWS_DATABASE)


class DurabilityConfig(Config):
    key: ClassVar[str] = "durable"

    enabled: bool = False


def build_durable_executor(jobs: DurableJobStore) -> Executor:
    from tz_ps_durable_runner import DbosExecutor

    return DbosExecutor(jobs)


def start_durable_runtime(storage: StorageConfig, runner: Runner) -> None:
    """Call this only once the Runner exists: the workflow it launches calls straight
    into that runner's worker."""
    from tz_ps_durable_runner import launch

    launch(workflows_url(storage), runner.worker)


def stop_durable_runtime() -> None:
    from tz_ps_durable_runner import shutdown

    shutdown()


def recover_interrupted_jobs(jobs: DurableJobStore, runner: Runner) -> None:
    """Re-dispatch every job the previous process left mid-flight; this writes a
    failure against the ones that cannot be re-run."""
    from tz_ps_durable_runner import reconcile_jobs

    reconcile_jobs(jobs, runner)
