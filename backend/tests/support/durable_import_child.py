"""Child process for the import recovery test: submit an import, then block inside its
save step, after the read step held the network, so the parent can kill this process
mid-flight. Given ``after-save``, it blocks once the network is saved, before the step's
result is checkpointed.

Run: python durable_import_child.py <state_dir> [after-save]
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from tz_ps_datawarehouse import (
    StorageConfig,
    build_heartbeat_store,
    build_import_store,
    build_run_store,
    build_solved_network_writer,
    build_workflow_run_store,
)
from tz_ps_durable_runner import (
    DbosExecutor,
    DbosImportExecutor,
    DbosScheduledJobSubmitter,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
)
from tz_ps_models import ImportOutcome, ImportStatus
from tz_ps_ports import SolverDependencies
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry

from tz_ps_conductor import ImportStagingSpace, NetworkImports, Project
from tz_ps_conductor.dependencies import (
    build_object_store,
    get_series_staging_space,
    get_warehouse,
)

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "example_3.nc"
PROJECT = "acme"
NETWORK = "iberia"
SENTINEL = "importing.sentinel"
IMPORT_ID = "import_id.txt"
ATTEMPTS = "attempts.log"
AFTER_SAVE = "after-save"
_BLOCK_SECONDS = 600


class BlockingImportSteps:
    def __init__(self, imports: NetworkImports, state_dir: Path, *, after_save: bool) -> None:
        self._imports = imports
        self._state_dir = state_dir
        self._after_save = after_save

    def mark_running(self, import_id: str) -> ImportStatus:
        return self._imports.mark_running(import_id)

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        return self._imports.read_staged_file(import_id)

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._imports.mark_saving(import_id)

    def save_read_network(self, import_id: str) -> ImportOutcome:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("child\n")
        if self._after_save:
            self._imports.save_read_network(import_id)
        (self._state_dir / SENTINEL).write_text("importing")
        time.sleep(_BLOCK_SECONDS)
        return self._imports.save_read_network(import_id)

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        self._imports.record_outcome(import_id, outcome)

    def discard_cancelled_network(self, import_id: str) -> None:
        self._imports.discard_cancelled_network(import_id)


def build_network_imports(storage: StorageConfig) -> NetworkImports:
    store = build_import_store(storage)
    return NetworkImports(
        projects=Project.build_factory(get_warehouse(), get_series_staging_space()),
        store=store,
        staging=ImportStagingSpace(storage.resolved_root_path / "imports"),
        executor=DbosImportExecutor(store),
        jobs=DbosScheduledJobSubmitter(),
    )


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


def main(state_dir: Path, *, after_save: bool) -> None:
    storage = StorageConfig(root_path=str(state_dir))
    imports = build_network_imports(storage)
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(storage),
            heartbeats=build_heartbeat_store(storage),
            workflow_run_store=build_workflow_run_store(storage),
            work=build_runner(storage).worker,
            config=DurableConfig(),
            imports=BlockingImportSteps(imports, state_dir, after_save=after_save),
        )
    )
    if not imports.projects.has_project(PROJECT):
        imports.projects.create(PROJECT)
    submitted = imports.submit(
        PROJECT,
        NETWORK,
        [FIXTURE.read_bytes()],
        file_format="pypsa-netcdf",
        file_name=FIXTURE.name,
        max_bytes=1 << 30,
    )
    (state_dir / IMPORT_ID).write_text(submitted.import_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]), after_save=sys.argv[2:] == [AFTER_SAVE])
