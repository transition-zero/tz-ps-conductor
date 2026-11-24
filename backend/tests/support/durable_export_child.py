"""Child process for the export recovery test: submit an export, then block inside its
write step so the parent can kill this process mid-flight. It reads its storage from the
inherited ``TZ_PS_CONDUCTOR_CONFIG``.

Run: python durable_export_child.py <state_dir>
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from tz_ps_datawarehouse import (
    StorageConfig,
    build_heartbeat_store,
    build_run_store,
    build_solved_network_writer,
    build_workflow_run_store,
)
from tz_ps_durable_runner import (
    DbosExecutor,
    DbosExportExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
)
from tz_ps_models import ExportOutcome, ExportStatus
from tz_ps_ports import SolverDependencies
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry

from tz_ps_conductor import NetworkExports, Project
from tz_ps_conductor.dependencies import (
    build_network_exports,
    build_object_store,
    get_config,
    get_export_store,
    get_warehouse,
)

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "example_3.nc"
PROJECT = "acme"
NETWORK = "iberia"
SENTINEL = "exporting.sentinel"
EXPORT_ID = "export_id.txt"
ATTEMPTS = "attempts.log"
PYPSA_NETCDF = "pypsa-netcdf"
_BLOCK_SECONDS = 600


class BlockingExportSteps:
    def __init__(self, exports: NetworkExports, state_dir: Path) -> None:
        self._exports = exports
        self._state_dir = state_dir

    def mark_running(self, export_id: str) -> ExportStatus:
        return self._exports.mark_running(export_id)

    def write_export_file(self, export_id: str) -> ExportOutcome | None:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("child\n")
        # Before the sentinel: the parent reads the id once the sentinel exists.
        (self._state_dir / EXPORT_ID).write_text(export_id)
        (self._state_dir / SENTINEL).write_text("exporting")
        time.sleep(_BLOCK_SECONDS)
        return self._exports.write_export_file(export_id)

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        self._exports.record_outcome(export_id, outcome)


def build_runner(storage: StorageConfig) -> Runner:
    """Only because the runtime takes a solve worker; nothing here solves."""
    runs = build_run_store(storage)
    config = DurableConfig()
    object_store = build_object_store(storage)
    return Runner(
        run_store=runs,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=SolverRegistry(SolverDependencies(object_store)),
        executor=DbosExecutor(runs, config.retry_policy, config.storage_retry_policy),
        handover=HandoverSpace(object_store, build_solved_network_writer(storage)),
    )


def build_durable_runtime(storage: StorageConfig, exports: object) -> DurableRuntime:
    return DurableRuntime(
        system_database_url=build_workflows_url(storage),
        heartbeats=build_heartbeat_store(storage),
        workflow_run_store=build_workflow_run_store(storage),
        work=build_runner(storage).worker,
        config=DurableConfig(heartbeat_seconds=0.1, takeover_seconds=1.0),
        exports=exports,  # type: ignore[arg-type]
    )


def main(state_dir: Path) -> None:
    storage = get_config(StorageConfig)
    exports = build_network_exports(DbosExportExecutor(get_export_store()))
    start_durable_runtime(build_durable_runtime(storage, BlockingExportSteps(exports, state_dir)))
    project = Project.create(PROJECT)
    project.import_network(
        NETWORK, FIXTURE, file_format=PYPSA_NETCDF, title="first", import_id="import-1"
    )
    exports.submit(PROJECT, NETWORK, file_format=PYPSA_NETCDF)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
