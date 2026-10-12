from __future__ import annotations

import asyncio
import shutil
import tempfile
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from sqlalchemy.engine import URL
    from tz_ps_datawarehouse import (
        DurableRunStore,
        NetworkWarehouse,
        ProjectWarehouse,
        Warehouse,
    )
    from tz_ps_ports import ObjectStore
    from tz_ps_runner import Runner, SolverRegistry

BuildDurableRunner = Callable[["SolverRegistry"], "Runner"]


@pytest.fixture(autouse=True)
def isolated_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Config defaults resolve through expanduser, so a test that builds the real
    dependencies without a `storage` section would otherwise read and write the
    developer's real ~/tz-ps-composer.
    """
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    return home


@pytest.fixture(autouse=True)
def registry_without_discovery() -> Iterator[None]:
    """Once tz_ps_composer is imported, every registry read discovers first. In the test
    process that would fill a registry a test patched to control which frameworks exist,
    and configure logging so caplog stops seeing records. Discovery on a registry read is
    proven in child processes, in tests/test_framework_discovery.py.

    Its own context, not the test's `monkeypatch`: a test that calls `monkeypatch.undo()`
    part-way through would otherwise put discovery back for the rest of that test.
    """
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("tz_ps_models.framework._discover", None)
        yield


@pytest.fixture
def object_store() -> ObjectStore:
    """The in-memory object store, so a suite gets it without naming an adapter."""
    from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

    return InMemoryObjectStore()


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture(scope="session")
def postgresql_server() -> Iterator[URL]:
    """One server for each test process, so each pytest-xdist worker starts its own."""
    from embedded_postgres.postgres_server import get_server
    from sqlalchemy.engine import make_url
    from tz_ps_datawarehouse.config import POSTGRESQL_SCHEME

    # Not under tmp_path: on Windows, Python 3.13 makes its 0o700 folders unreadable to initdb.
    folder = Path(tempfile.gettempdir()) / f"tz-ps-postgresql-{uuid.uuid4().hex}"
    folder.mkdir()
    server = get_server(folder / "data", cleanup_mode="delete")
    try:
        yield make_url(server.get_uri()).set(drivername=POSTGRESQL_SCHEME, password=None)
    finally:
        server.cleanup()
        shutil.rmtree(folder, ignore_errors=True)


@pytest.fixture()
def postgresql_url(postgresql_server: URL) -> Iterator[str]:
    """An empty database of its own for each test."""
    database = f"test_{uuid.uuid4().hex}"
    _run_as_administrator(postgresql_server, f'CREATE DATABASE "{database}"')
    yield postgresql_server.set(database=database).render_as_string(hide_password=False)
    _run_as_administrator(postgresql_server, f'DROP DATABASE "{database}" WITH (FORCE)')


def _run_as_administrator(server: URL, statement: str) -> None:
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    async def run() -> None:
        # CREATE DATABASE refuses to run inside a transaction.
        engine = create_async_engine(server, isolation_level="AUTOCOMMIT", poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                await connection.exec_driver_sql(statement)
        finally:
            await engine.dispose()

    asyncio.run(run())


@pytest.fixture
def run_store(tmp_path: Path) -> DurableRunStore:
    # Imported here rather than at module level: this plugin loads into every member's
    # suite, including those that do not install the sqlite extra.
    from tz_ps_datawarehouse import StorageConfig, build_run_store

    return build_run_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def _temporary_warehouse(tmp_path: Path) -> Warehouse:
    from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_warehouse

    return build_warehouse(
        StorageConfig(root_path=str(tmp_path), warehouse_kind=WarehouseKind.NON_VERSIONED)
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
    from tz_ps_datawarehouse import StorageConfig, build_run_store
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

    from tz_ps_composer.dependencies import get_warehouse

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
            # The port, not an adapter: only tz_ps_composer may name one, and this
            # runtime and its solver share one process, so a store in memory serves.
            handover=HandoverSpace(InMemoryObjectStore()),
        )
        start_durable_runtime(
            DurableRuntime(
                system_database_url=build_workflows_url(storage),
                work=runner.worker,
                config=config,
            )
        )
        return runner

    yield _build_runner
    stop_durable_runtime()
