from __future__ import annotations

import importlib
import sys
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest

if TYPE_CHECKING:
    from tz_ps_datawarehouse import (
        DurableRunStore,
        NetworkWarehouse,
        ProjectWarehouse,
        Warehouse,
    )
    from tz_ps_models import Framework, FrameworkGuide
    from tz_ps_ports import ObjectStore
    from tz_ps_runner import Runner, SolverRegistry
    from tz_ps_testing.announced_entry_point import AnnouncedEntryPoint

    from tz_ps_conductor import Project

BuildDurableRunner = Callable[["SolverRegistry"], "Runner"]


@pytest.fixture(scope="session")
def duckdb_folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """One ``~/.duckdb`` for each test process, which every test's home links to: DuckDB
    installs its 42 MB ``postgres`` extension under the home, and one copy for each test
    fills a CI runner's disk."""
    return tmp_path_factory.mktemp("duckdb")


@pytest.fixture(scope="session")
def matplotlib_folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """One matplotlib config folder for each test process: PyPSA imports matplotlib, which
    builds its font cache under the home, about 14 seconds a solve process on a Mac."""
    return tmp_path_factory.mktemp("matplotlib")


@pytest.fixture(scope="session", autouse=True)
def scheduled_jobs_drained_on_stop() -> Iterator[None]:
    from tz_ps_testing.scheduled_job_drain import configure_the_stop_to_let_scheduled_jobs_end

    with pytest.MonkeyPatch.context() as patch:
        configure_the_stop_to_let_scheduled_jobs_end(patch)
        yield


@pytest.fixture(autouse=True)
def isolated_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, duckdb_folder: Path, matplotlib_folder: Path
) -> Path:
    """Config defaults resolve through expanduser, so a test that builds the real
    dependencies without a `storage` section would otherwise read and write the
    developer's real ~/tz-ps-conductor.
    """
    home = tmp_path / "home"
    home.mkdir()
    _create_folder_link(home / ".duckdb", duckdb_folder)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    monkeypatch.setenv("MPLCONFIGDIR", str(matplotlib_folder))
    return home


def _create_folder_link(link: Path, target: Path) -> None:
    if sys.platform != "win32":
        link.symlink_to(target, target_is_directory=True)
        return
    import _winapi

    # A junction, because a symbolic link needs a privilege a Windows runner may lack.
    _winapi.CreateJunction(str(target), str(link))


@pytest.fixture(autouse=True)
def logging_left_unconfigured() -> None:
    """A lib test that reaches get_warehouse or get_runner configures logging, and caplog
    in a later test in the same process then catches records it should not. Cleared before
    the test, not after: a test's own patch of the entry points is still in place at
    teardown, and the clear reads them."""
    logging_config = sys.modules.get("tz_ps_conductor.logging_config")
    if logging_config is not None:
        logging_config.clear_logging_handlers()


@pytest.fixture(autouse=True)
def registry_without_discovery() -> Iterator[None]:
    """Once tz_ps_conductor is imported, every registry read discovers first. In the test
    process that would fill a registry a test patched to control which frameworks exist,
    and configure logging so caplog stops seeing records. Discovery on a registry read is
    proven in child processes, in tests/test_framework_discovery.py.

    Its own context, not the test's `monkeypatch`: a test that calls `monkeypatch.undo()`
    part-way through would otherwise put discovery back for the rest of that test.
    """
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("tz_ps_models.framework._discover", None)
        yield


@pytest.fixture()
def announce(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[..., None]]:
    """Adds warehouse entry points beside the ones this install has, and rediscovers."""
    # Imported inside the body: this module is a pytest11 plugin and loads for every suite.
    from importlib.metadata import entry_points

    from tz_ps_datawarehouse import WAREHOUSE_ENTRY_POINT_GROUP
    from tz_ps_datawarehouse import backends as backends_module

    installed = list(entry_points(group=WAREHOUSE_ENTRY_POINT_GROUP))
    announced: list[AnnouncedEntryPoint] = []
    monkeypatch.setattr(backends_module, "entry_points", lambda group: [*installed, *announced])

    def add(*more: AnnouncedEntryPoint) -> None:
        announced.extend(more)
        backends_module.discover_backends.cache_clear()

    yield add
    backends_module.discover_backends.cache_clear()


@pytest.fixture
def registered_frameworks() -> None:
    """``registry_without_discovery`` leaves each out until a test imports its package."""
    from importlib.metadata import entry_points

    from tz_ps_models.framework import Framework

    for entry_point in entry_points(group="tz_ps_conductor.frameworks"):
        Framework.register(entry_point.load()())


@pytest.fixture
def object_store() -> ObjectStore:
    """The in-memory object store, so a suite gets it without naming an adapter."""
    from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

    return InMemoryObjectStore()


@pytest.fixture
def run_project() -> Project:
    from tz_ps_testing.workflow_runs import create_run_project

    return create_run_project()


@pytest.fixture(scope="session")
def postgresql_server(duckdb_folder: Path) -> Iterator[str]:
    """One server for each test process, so each pytest-xdist worker starts its own.

    DuckDB's ``postgres`` extension is installed here because the first series read would
    otherwise download it inside an HTTP request, past the test client's timeout."""
    import duckdb
    from tz_ps_testing.postgresql import build_server_url, run_embedded_server

    extensions = (duckdb_folder / "extensions").as_posix()
    with duckdb.connect(config={"extension_directory": extensions}) as connection:
        connection.execute("INSTALL postgres")
    with run_embedded_server() as server:
        yield build_server_url(server)


@pytest.fixture()
def postgresql_url(postgresql_server: str) -> Iterator[str]:
    """An empty database of its own for each test."""
    from tz_ps_testing.postgresql import create_test_database

    yield from create_test_database(postgresql_server)


@pytest.fixture()
def answered_numbers() -> Iterator[list[str]]:
    """Every statement whose answer held series numbers: the column ``values``, or its binary
    form, which the PostgreSQL warehouse labels ``series_bytes``."""
    from sqlalchemy import event
    from sqlalchemy.engine import Engine

    statements: list[str] = []
    watched = {"values", "series_bytes"}

    def record(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        if watched.intersection(column[0] for column in cursor.description or ()):
            statements.append(statement)

    event.listen(Engine, "after_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(Engine, "after_cursor_execute", record)


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture
def run_store(tmp_path: Path) -> DurableRunStore:
    # Imported here rather than at module level: this plugin loads into every member's
    # suite, including those that do not install the sqlite extra.
    from tz_ps_datawarehouse import StorageConfig, build_run_store

    return build_run_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def _temporary_warehouse(tmp_path: Path) -> Warehouse:
    from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_warehouse
    from tz_ps_testing.warehouses import build_warehouse_dependencies

    return build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(root_path=str(tmp_path), warehouse_kind=WarehouseKind.NON_VERSIONED)
        )
    )


@pytest.fixture
def networks(_temporary_warehouse: Warehouse) -> NetworkWarehouse:
    return _temporary_warehouse.networks


@pytest.fixture
def projects(_temporary_warehouse: Warehouse) -> ProjectWarehouse:
    return _temporary_warehouse.projects


@pytest.fixture
def build_durable_runner(tmp_path: Path) -> Iterator[BuildDurableRunner]:
    """Teardown is unconditional: DBOS is a process-wide singleton, so a leaked one
    breaks the next test.
    """
    # Imported inside the body, not at module scope: this module is a pytest11 plugin
    # and so loads for every suite in the workspace, including ones with no durable
    # dependency at all.
    from tz_ps_datawarehouse import (
        StorageConfig,
        build_heartbeat_store,
        build_run_store,
        build_solved_network_writer,
        build_workflow_run_store,
    )
    from tz_ps_durable_runner import (
        DbosExecutor,
        DurableConfig,
        DurableRuntime,
        build_workflows_url,
        start_durable_runtime,
        stop_durable_runtime,
    )
    from tz_ps_runner import HandoverSpace, Runner
    from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

    from tz_ps_conductor.dependencies import get_warehouse

    def _build_runner(solvers: SolverRegistry) -> Runner:
        storage = StorageConfig(root_path=str(tmp_path))
        runs = build_run_store(storage)
        config = DurableConfig(
            backoff_seconds=0.01,
            backoff_rate=1.0,
            storage_backoff_seconds=0.01,
            storage_backoff_rate=1.0,
        )
        runner = Runner(
            run_store=runs,
            networks=get_warehouse().networks,
            projects=get_warehouse().projects,
            solvers=solvers,
            executor=DbosExecutor(runs, config.retry_policy, config.storage_retry_policy),
            # The port, not an adapter: only tz_ps_conductor may name one, and this
            # runtime and its solver share one process, so a store in memory serves.
            handover=HandoverSpace(InMemoryObjectStore(), build_solved_network_writer(storage)),
        )
        start_durable_runtime(
            DurableRuntime(
                system_database_url=build_workflows_url(storage),
                heartbeats=build_heartbeat_store(storage),
                workflow_run_store=build_workflow_run_store(storage),
                work=runner.worker,
                config=config,
            )
        )
        return runner

    yield _build_runner
    stop_durable_runtime()


@pytest.fixture
def register_stub_framework(
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[..., Framework]:
    import tz_ps_models.framework as framework_registry
    from tz_ps_testing.stub_framework import StubFramework

    def _add(name: str, guide: FrameworkGuide | None = None) -> Framework:
        stub = StubFramework(name, guide)
        monkeypatch.setitem(framework_registry._frameworks, stub.normalised_name, stub)
        return stub

    return _add


@pytest.fixture
def unregister_framework(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    import tz_ps_models.framework as framework_registry
    from tz_ps_testing.stub_framework import StubFramework

    def _remove(name: str) -> None:
        normalised = StubFramework(name).normalised_name
        monkeypatch.delitem(framework_registry._frameworks, normalised, raising=False)

    return _remove


InstallStepPackage = Callable[[str, Mapping[str, str], Mapping[str, str]], None]


@pytest.fixture
def install_step_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[InstallStepPackage]:
    """Installs a distribution as pip leaves one, its modules and the
    ``tz_ps_workflow.steps`` entry points that announce some of them, and makes the next
    registry read discover the steps again."""
    site = tmp_path / "site-packages"
    site.mkdir()
    monkeypatch.syspath_prepend(str(site))
    written: list[str] = []

    def write_package(
        name: str, modules: Mapping[str, str], entry_points: Mapping[str, str]
    ) -> None:
        for module, source in modules.items():
            _write_module(site, module, source)
            written.append(module)
        _write_metadata(site, name, entry_points)
        importlib.invalidate_caches()
        monkeypatch.setattr("tz_ps_workflow._registry._announced", None)
        monkeypatch.setattr("tz_ps_workflow._registry._discovered", None)

    yield write_package
    # A package left in sys.modules keeps this folder as its path, so a later test reads it.
    for module in written:
        parts = module.split(".")
        for depth in range(len(parts), 0, -1):
            sys.modules.pop(".".join(parts[:depth]), None)


def _write_metadata(site: Path, name: str, entry_points: Mapping[str, str]) -> None:
    metadata = site / f"{name.replace('-', '_')}-1.0.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n", encoding="utf-8"
    )
    lines = [f"{entry} = {module}" for entry, module in entry_points.items()]
    (metadata / "entry_points.txt").write_text(
        "\n".join(["[tz_ps_workflow.steps]", *lines, ""]), encoding="utf-8"
    )


def _write_module(site: Path, module: str, source: str) -> None:
    *packages, leaf = module.split(".")
    for depth in range(1, len(packages) + 1):
        folder = site.joinpath(*packages[:depth])
        folder.mkdir(exist_ok=True)
        (folder / "__init__.py").touch()
    site.joinpath(*packages, f"{leaf}.py").write_text(source, encoding="utf-8")
