"""The child is killed outright while its import is mid-step, and a second runtime is then
launched in this process against the same SQLite files and staged file.
"""

from __future__ import annotations

import json
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path

import pytest
from dbos import DBOS, WorkflowStatusString
from tz_ps_datawarehouse import (
    ExecutorHeartbeatStore,
    StorageConfig,
    WarehouseKind,
    build_heartbeat_store,
    build_import_store,
    build_workflow_run_store,
)
from tz_ps_durable_runner import (
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_models import ImportOutcome, ImportStatus, NetworkImport, NetworkKey, NetworkModel

from tests.support.durable_import_child import (
    AFTER_SAVE,
    ATTEMPTS,
    FIXTURE,
    IMPORT_ID,
    NETWORK,
    PROJECT,
    SENTINEL,
    build_network_imports,
    build_runner,
)
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import NetworkImports, Project
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)

_CHILD = Path(__file__).parent / "support" / "durable_import_child.py"

pytestmark = pytest.mark.slow


@dataclass
class StartGate:
    started: threading.Event = field(default_factory=threading.Event)
    let_go: threading.Event = field(default_factory=threading.Event)


class HeldTakeOver:
    """Until ``let_go``, every executor that ever beat counts as live, so no take-over
    recovers the killed child's import."""

    def __init__(self, beats: ExecutorHeartbeatStore, let_go: threading.Event) -> None:
        self._beats = beats
        self._let_go = let_go

    def record_beat(self, executor_id: str, beat_at: float) -> None:
        self._beats.record_beat(executor_id, beat_at)

    def list_live_executor_ids(self, since: float) -> list[str]:
        return self._beats.list_live_executor_ids(since if self._let_go.is_set() else 0.0)

    def discard_beat(self, executor_id: str) -> None:
        if self._let_go.is_set():
            self._beats.discard_beat(executor_id)

    def discard_beats_before(self, before: float) -> None:
        if self._let_go.is_set():
            self._beats.discard_beats_before(before)


class RecordingImportSteps:
    """A gate holds each import at its start; a recovered import replays its start, so
    the gate does not hold it."""

    def __init__(
        self, imports: NetworkImports, state_dir: Path, gate: StartGate | None = None
    ) -> None:
        self._imports = imports
        self._state_dir = state_dir
        self._gate = gate

    def mark_running(self, import_id: str) -> ImportStatus:
        if self._gate is not None:
            self._gate.started.set()
            assert self._gate.let_go.wait(TIMEOUT_SECONDS), "the import was never let start"
        return self._imports.mark_running(import_id)

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        return self._imports.read_staged_file(import_id)

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._imports.mark_saving(import_id)

    def save_read_network(self, import_id: str) -> ImportOutcome:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("recovered\n")
        return self._imports.save_read_network(import_id)

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        self._imports.record_outcome(import_id, outcome)

    def discard_cancelled_network(self, import_id: str) -> None:
        self._imports.discard_cancelled_network(import_id)


@pytest.fixture
def relaunch(tmp_path: Path) -> Iterator[Callable[..., NetworkImports]]:
    def _relaunch(
        gate: StartGate | None = None,
        import_concurrency: int = 2,
        let_take_over: threading.Event | None = None,
    ) -> NetworkImports:
        storage = StorageConfig(root_path=str(tmp_path))
        imports = build_network_imports(storage)
        beats: ExecutorHeartbeatStore = build_heartbeat_store(storage)
        if let_take_over is not None:
            beats = HeldTakeOver(beats, let_take_over)
        start_durable_runtime(
            DurableRuntime(
                system_database_url=build_workflows_url(storage),
                heartbeats=beats,
                workflow_run_store=build_workflow_run_store(storage),
                work=build_runner(storage).worker,
                config=DurableConfig(
                    heartbeat_seconds=0.1,
                    takeover_seconds=1.0,
                    import_concurrency=import_concurrency,
                ),
                imports=RecordingImportSteps(imports, tmp_path, gate),
            )
        )
        return imports

    yield _relaunch
    stop_durable_runtime()


def _kill_child_mid_import(state_dir: Path, *arguments: str) -> str:
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir), *arguments])
    sentinel = state_dir / SENTINEL
    try:
        wait_until(
            lambda: sentinel.exists() or child.poll() is not None, "the child to start importing"
        )
        assert sentinel.exists(), f"the child exited with {child.returncode} before importing"
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
    child.wait(timeout=TIMEOUT_SECONDS)
    return (state_dir / IMPORT_ID).read_text()


def _wait_for_the_outcome(imports: NetworkImports, import_id: str) -> NetworkImport:
    wait_until(lambda: imports.get(import_id).outcome is not None, "the import's outcome")
    return imports.get(import_id)


def test_an_import_killed_mid_flight_completes_from_its_staged_file(
    tmp_path: Path, relaunch: Callable[[], NetworkImports]
) -> None:
    # Arrange
    import_id = _kill_child_mid_import(tmp_path)
    interrupted = build_import_store(StorageConfig(root_path=str(tmp_path))).get(import_id)
    assert interrupted.status is ImportStatus.RUNNING, interrupted
    staged = tmp_path / "imports" / interrupted.request.staged_file
    assert staged.is_file()

    # Act
    imports = relaunch()

    # Assert
    imported = _wait_for_the_outcome(imports, import_id)
    assert imported.status is ImportStatus.SUCCEEDED, imported
    network = imports.projects.get(PROJECT).get_network_record(NETWORK)
    assert imported.outcome is not None
    assert network.version.version_id == imported.outcome.version_id
    wait_until(lambda: not staged.exists(), "the staged file to be discarded")
    # Two entries means the save step itself ran again, not that a record was re-read.
    assert (tmp_path / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]


class _NoQueue:
    """The killed process's executor would have found the workflow running, and left it."""

    def submit_import(self, import_id: str) -> None:
        raise AssertionError("nothing submits here")

    def cancel_import(self, import_id: str) -> None:
        pass


def _wait_for_the_workflow(imports: NetworkImports, import_id: str, *statuses: str) -> None:
    workflow_id = imports.get(import_id).workflow_id
    assert workflow_id is not None

    def has_status() -> bool:
        workflow = DBOS.get_workflow_status(workflow_id)
        return workflow is not None and workflow.status in statuses

    wait_until(has_status, f"the import's workflow to be one of {statuses}")


def test_an_import_cancelled_after_its_save_then_killed_deletes_its_network(
    tmp_path: Path, relaunch: Callable[[], NetworkImports]
) -> None:
    # Arrange
    import_id = _kill_child_mid_import(tmp_path, AFTER_SAVE)
    storage = StorageConfig(root_path=str(tmp_path))
    replace(build_network_imports(storage), executor=_NoQueue()).cancel(import_id)

    # Act
    imports = relaunch()

    # Assert
    _wait_for_the_workflow(imports, import_id, WorkflowStatusString.SUCCESS.value)
    assert imports.get(import_id).status is ImportStatus.CANCELLED
    assert not imports.projects.get(PROJECT).has_network(NETWORK)


def test_an_import_killed_after_its_save_and_cancelled_while_requeued_deletes_its_network(
    tmp_path: Path, relaunch: Callable[..., NetworkImports]
) -> None:
    # Arrange
    import_id = _kill_child_mid_import(tmp_path, AFTER_SAVE)
    gate = StartGate()
    let_take_over = threading.Event()
    # One import at a time, and the take-over held until the blocker has the slot: the
    # recovered workflow then waits in the queue.
    imports = relaunch(gate, import_concurrency=1, let_take_over=let_take_over)
    blocker = imports.submit(
        PROJECT,
        "blocker",
        [FIXTURE.read_bytes()],
        file_format="pypsa-netcdf",
        file_name=FIXTURE.name,
        max_bytes=1 << 30,
    )
    assert gate.started.wait(TIMEOUT_SECONDS), "the blocking import never started"
    let_take_over.set()
    _wait_for_the_workflow(imports, import_id, WorkflowStatusString.ENQUEUED.value)

    # Act
    imports.cancel(import_id)
    gate.let_go.set()

    # Assert
    _wait_for_the_outcome(imports, blocker.import_id)
    _wait_for_the_workflow(
        imports,
        import_id,
        WorkflowStatusString.SUCCESS.value,
        WorkflowStatusString.CANCELLED.value,
    )
    assert imports.get(import_id).status is ImportStatus.CANCELLED
    assert not imports.projects.get(PROJECT).has_network(NETWORK)


def _use_warehouse(monkeypatch: pytest.MonkeyPatch, root: Path, kind: WarehouseKind) -> None:
    storage = {"root_path": str(root), "warehouse_kind": kind.value}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()


@pytest.mark.parametrize(
    ("saved_under", "replayed_under"),
    [
        (WarehouseKind.GIT, WarehouseKind.GIT),
        (WarehouseKind.NON_VERSIONED, WarehouseKind.NON_VERSIONED),
        (WarehouseKind.GIT, WarehouseKind.NON_VERSIONED),
        (WarehouseKind.NON_VERSIONED, WarehouseKind.GIT),
    ],
)
def test_an_import_killed_after_its_save_succeeds_with_the_version_it_saved(
    tmp_path: Path,
    relaunch: Callable[[], NetworkImports],
    monkeypatch: pytest.MonkeyPatch,
    saved_under: WarehouseKind,
    replayed_under: WarehouseKind,
) -> None:
    # Arrange
    _use_warehouse(monkeypatch, tmp_path, saved_under)
    import_id = _kill_child_mid_import(tmp_path, AFTER_SAVE)
    _use_warehouse(monkeypatch, tmp_path, replayed_under)

    # Act
    imports = relaunch()

    # Assert
    imported = _wait_for_the_outcome(imports, import_id)
    assert imported.status is ImportStatus.SUCCEEDED, imported
    assert imported.outcome is not None
    versions = imports.projects.get(PROJECT).list_versions(NETWORK)
    assert [version.version_id for version in versions] == [imported.outcome.version_id]
    assert (tmp_path / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]


def _create_the_earlier_network(*, same_content: bool) -> None:
    project = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).create(PROJECT)
    if same_content:
        project.import_network(
            NETWORK,
            FIXTURE,
            file_format="pypsa-netcdf",
            title="earlier",
            import_id="earlier-import",
        )
    else:
        get_warehouse().networks.add(
            NetworkModel(project_name=PROJECT, name=NETWORK, framework_name="pypsa"), "earlier"
        )


@pytest.mark.parametrize("same_content", [True, False], ids=["same-content", "other-content"])
def test_an_import_of_a_network_recreated_under_non_versioned_succeeds_under_git(
    tmp_path: Path,
    relaunch: Callable[[], NetworkImports],
    monkeypatch: pytest.MonkeyPatch,
    same_content: bool,
) -> None:
    # Arrange
    _use_warehouse(monkeypatch, tmp_path, WarehouseKind.GIT)
    _create_the_earlier_network(same_content=same_content)
    _use_warehouse(monkeypatch, tmp_path, WarehouseKind.NON_VERSIONED)
    get_warehouse().networks.delete(NetworkKey(project=PROJECT, name=NETWORK))
    import_id = _kill_child_mid_import(tmp_path, AFTER_SAVE)
    _use_warehouse(monkeypatch, tmp_path, WarehouseKind.GIT)

    # Act
    imports = relaunch()

    # Assert
    imported = _wait_for_the_outcome(imports, import_id)
    assert imported.status is ImportStatus.SUCCEEDED, imported
    assert imported.outcome is not None
    versions = imports.projects.get(PROJECT).list_versions(NETWORK)
    assert [version.version_id for version in versions] == [imported.outcome.version_id]
