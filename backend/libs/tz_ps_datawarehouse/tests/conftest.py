from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from alembic import command
from embedded_postgres.postgres_server import PostgresServer
from sqlalchemy import Connection, Table, create_engine, event, insert, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    DurableRunStore,
    ExecutorHeartbeatStore,
    ExportStore,
    ImportStore,
    LogCap,
    NetworkWarehouse,
    PostgresqlLimits,
    ProjectWarehouse,
    StorageConfig,
    ViewWarehouse,
    WarehouseKind,
    WorkflowRunStore,
    WorkflowWarehouse,
    build_async_warehouse,
    build_export_store,
    build_heartbeat_store,
    build_import_store,
    build_warehouse,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import calculate_group, find_group_file
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    has_git_project_record,
    has_json_project,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (
    GitJsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_view_warehouse import (
    JsonViewWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_engine, migrate_to_head
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    build_migration_config as build_postgresql_migration_config,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    WORKFLOW_RUNS as POSTGRESQL_WORKFLOW_RUNS,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    WORKFLOW_STEPS as POSTGRESQL_WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.export_store import PostgresqlExportStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
    PostgresqlExecutorHeartbeatStore,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import PostgresqlImportStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import PostgresqlRunStore
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
    PostgresqlWorkflowRunStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import (
    build_migration_config as build_sqlite_migration_config,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import (
    WORKFLOW_RUNS as SQLITE_WORKFLOW_RUNS,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import (
    WORKFLOW_STEPS as SQLITE_WORKFLOW_STEPS,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import (
    SyncDurableRunStore,
    SyncExecutorHeartbeatStore,
    SyncExportStore,
    SyncImportStore,
    SyncNetworkWarehouse,
    SyncProjectWarehouse,
    SyncViewWarehouse,
    SyncWorkflowRunStore,
    SyncWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import (
    ThreadedDurableRunStore,
    ThreadedExportStore,
    ThreadedImportStore,
    ThreadedNetworkWarehouse,
    ThreadedProjectWarehouse,
    ThreadedViewWarehouse,
    ThreadedWorkflowWarehouse,
)
from tz_ps_models import RUN_VALUES_COLUMNS, NetworkKey, NetworkStatus, ObjectKey
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.postgresql import build_server_url, create_test_database, run_embedded_server
from tz_ps_testing.warehouses import build_warehouse_dependencies


@pytest.fixture()
def restartable_postgresql_server() -> Iterator[PostgresServer]:
    """A server of its own, so a restart leaves every other test's server alone."""
    with run_embedded_server() as server:
        yield server


@pytest.fixture()
def restartable_postgresql_url(restartable_postgresql_server: PostgresServer) -> Iterator[str]:
    yield from create_test_database(build_server_url(restartable_postgresql_server))


@pytest.fixture()
def read_postgresql() -> Callable[..., list[Any]]:
    """Runs one statement on its own connection, beside the warehouse's own."""
    return _read_postgresql


def _read_postgresql(
    url: str, statement: str, parameters: dict[str, Any] | None = None
) -> list[Any]:
    async def run() -> list[Any]:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                found = await connection.execute(text(statement), parameters or {})
                return list(found.all())
        finally:
            await engine.dispose()

    return asyncio.run(run())


@pytest.fixture()
def record_postgresql_run(postgresql_url: str) -> Callable[[str], None]:
    """Records a run under the given id, as ``Runner.solve`` does before a run's save
    names it."""
    return partial(_record_run, postgresql_url)


def _record_run(url: str, run_id: str) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(text(_RECORD_RUN), {"run_id": run_id})
        finally:
            await engine.dispose()

    asyncio.run(run())


_RECORD_RUN = (
    "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
    "input_series_key, target_kind, solve_params_json, created_at) "
    "VALUES (:run_id, 'handover', 'pypsa', 'load/topology.json', 'load/series.parquet', "
    "'new-version', '{}', now()) ON CONFLICT (run_id) DO NOTHING"
)


@pytest.fixture()
def fetched_rows() -> Iterator[list[dict[str, Any]]]:
    """Every row fetched whose statement answered a ``component_type`` column."""
    rows: list[dict[str, Any]] = []

    def record(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        columns = [column[0] for column in cursor.description or ()]
        if "component_type" in columns:
            # asyncpg's adapted cursor holds every fetched row in `_rows` until it is read.
            rows.extend(dict(zip(columns, fetched, strict=True)) for fetched in cursor._rows)

    event.listen(Engine, "after_cursor_execute", record)
    try:
        yield rows
    finally:
        event.remove(Engine, "after_cursor_execute", record)


@pytest.fixture()
def event_loop_thread() -> Iterator[EventLoopThread]:
    with EventLoopThread() as started:
        yield started


def _sqlite_run_store(database_url: str, request: pytest.FixtureRequest) -> DurableRunStore:
    return SqliteRunStore(database_url)


def _sqlite_run_store_through_the_async_form(
    database_url: str, request: pytest.FixtureRequest
) -> DurableRunStore:
    threaded = ThreadedDurableRunStore(SqliteRunStore(database_url))
    return SyncDurableRunStore(threaded, request.getfixturevalue("event_loop_thread"))


def _postgresql_run_store(database_url: str, request: pytest.FixtureRequest) -> DurableRunStore:
    return _build_postgresql_run_store(request, LogCap())


def _build_postgresql_run_store(request: pytest.FixtureRequest, log_cap: LogCap) -> DurableRunStore:
    loop_thread: EventLoopThread = request.getfixturevalue("event_loop_thread")
    url = request.getfixturevalue("postgresql_url")
    limits = PostgresqlLimits()
    migrate_to_head(url, limits)
    engine = build_engine(url, limits)
    request.addfinalizer(lambda: loop_thread.run_until_complete(engine.dispose()))
    return SyncDurableRunStore(PostgresqlRunStore(engine, log_cap), loop_thread)


@pytest.fixture(
    params=[_sqlite_run_store, _sqlite_run_store_through_the_async_form, _postgresql_run_store],
    ids=["sqlite", "sqlite-through-async", "postgresql"],
)
def run_store(request: pytest.FixtureRequest, database_url: str) -> DurableRunStore:
    """A new backend joins the contract suite by joining `params`."""
    store: DurableRunStore = request.param(database_url, request)
    return store


def _sqlite_import_store(request: pytest.FixtureRequest) -> ImportStore:
    root = request.getfixturevalue("tmp_path")
    return build_import_store(StorageConfig(root_path=str(root)))


def _sqlite_import_store_through_the_async_form(request: pytest.FixtureRequest) -> ImportStore:
    threaded = ThreadedImportStore(_sqlite_import_store(request))
    return SyncImportStore(threaded, request.getfixturevalue("event_loop_thread"))


def _postgresql_import_store(request: pytest.FixtureRequest) -> ImportStore:
    loop_thread: EventLoopThread = request.getfixturevalue("event_loop_thread")
    url = request.getfixturevalue("postgresql_url")
    limits = PostgresqlLimits()
    migrate_to_head(url, limits)
    engine = build_engine(url, limits)
    request.addfinalizer(lambda: loop_thread.run_until_complete(engine.dispose()))
    return SyncImportStore(PostgresqlImportStore(engine), loop_thread)


@pytest.fixture(
    params=[
        _sqlite_import_store,
        _sqlite_import_store_through_the_async_form,
        _postgresql_import_store,
    ],
    ids=["sqlite", "sqlite-through-async", "postgresql"],
)
def import_store(request: pytest.FixtureRequest) -> ImportStore:
    store: ImportStore = request.param(request)
    return store


def _sqlite_export_store(request: pytest.FixtureRequest) -> ExportStore:
    root = request.getfixturevalue("tmp_path")
    return build_export_store(StorageConfig(root_path=str(root)))


def _sqlite_export_store_through_the_async_form(request: pytest.FixtureRequest) -> ExportStore:
    threaded = ThreadedExportStore(_sqlite_export_store(request))
    return SyncExportStore(threaded, request.getfixturevalue("event_loop_thread"))


def _postgresql_export_store(request: pytest.FixtureRequest) -> ExportStore:
    loop_thread: EventLoopThread = request.getfixturevalue("event_loop_thread")
    url = request.getfixturevalue("postgresql_url")
    limits = PostgresqlLimits()
    migrate_to_head(url, limits)
    engine = build_engine(url, limits)
    request.addfinalizer(lambda: loop_thread.run_until_complete(engine.dispose()))
    return SyncExportStore(PostgresqlExportStore(engine), loop_thread)


@pytest.fixture(
    params=[
        _sqlite_export_store,
        _sqlite_export_store_through_the_async_form,
        _postgresql_export_store,
    ],
    ids=["sqlite", "sqlite-through-async", "postgresql"],
)
def export_store(request: pytest.FixtureRequest) -> ExportStore:
    store: ExportStore = request.param(request)
    return store


_SQLITE_REVISION_BEFORE_FORMATS = "0019"
_POSTGRESQL_REVISION_BEFORE_FORMATS = "0009"
_INSERT_IMPORT_WITHOUT_FORMAT = (
    "INSERT INTO imports (import_id, project, network_name, framework, file_name, staged_file, "
    "status, created_at) VALUES (:import_id, 'acme', 'iberia', :framework, 'iberia.nc', "
    "'0123.nc', 'queued', {created_at})"
)


def _build_sqlite_store_over_an_import_without_format(
    request: pytest.FixtureRequest, import_id: str, framework: str
) -> ImportStore:
    storage = StorageConfig(root_path=str(request.getfixturevalue("tmp_path")))
    storage.state_path.mkdir(parents=True)
    configuration = build_sqlite_migration_config()
    configuration.set_main_option("sqlalchemy.url", storage.jobs_url)
    command.upgrade(configuration, _SQLITE_REVISION_BEFORE_FORMATS)
    insert_statement = _INSERT_IMPORT_WITHOUT_FORMAT.format(
        created_at="'2020-01-01T00:00:00+00:00'"
    )
    with create_engine(storage.jobs_url).begin() as connection:
        connection.execute(text(insert_statement), {"import_id": import_id, "framework": framework})
    return build_import_store(storage)


def _build_postgresql_store_over_an_import_without_format(
    request: pytest.FixtureRequest, import_id: str, framework: str
) -> ImportStore:
    url = request.getfixturevalue("postgresql_url")
    insert_statement = text(_INSERT_IMPORT_WITHOUT_FORMAT.format(created_at="now()"))

    def upgrade_and_insert(connection: Connection) -> None:
        configuration = build_postgresql_migration_config()
        configuration.attributes["connection"] = connection
        command.upgrade(configuration, _POSTGRESQL_REVISION_BEFORE_FORMATS)
        connection.execute(insert_statement, {"import_id": import_id, "framework": framework})

    async def run() -> None:
        engine = build_engine(url, PostgresqlLimits())
        try:
            async with engine.begin() as connection:
                await connection.run_sync(upgrade_and_insert)
        finally:
            await engine.dispose()

    asyncio.run(run())
    return build_import_store(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=url),
        )
    )


@pytest.fixture(
    params=[
        _build_sqlite_store_over_an_import_without_format,
        _build_postgresql_store_over_an_import_without_format,
    ],
    ids=["sqlite", "postgresql"],
)
def build_store_over_an_import_without_format(
    request: pytest.FixtureRequest,
) -> Callable[[str, str], ImportStore]:
    """Records an import of the given id and framework at the revision before the ``format``
    column, then answers the store, which migrates to head."""
    return partial(request.param, request)


class _WorkflowStores(NamedTuple):
    """The workflow run store and the heartbeat store of one backend, on one database."""

    runs: WorkflowRunStore
    heartbeats: ExecutorHeartbeatStore
    write_step_row: Callable[[dict[str, Any]], None]
    write_run_row: Callable[[dict[str, Any]], None]


def _sqlite_workflow_stores(request: pytest.FixtureRequest) -> _WorkflowStores:
    storage = StorageConfig(root_path=str(request.getfixturevalue("tmp_path")))

    def write_row(table: Table, row: dict[str, Any]) -> None:
        stored = {
            field: value.isoformat() if isinstance(value, datetime) else value
            for field, value in row.items()
        }
        with create_engine(storage.jobs_url).begin() as connection:
            connection.execute(insert(table).values(stored))

    return _WorkflowStores(
        build_workflow_run_store(storage),
        build_heartbeat_store(storage),
        partial(write_row, SQLITE_WORKFLOW_STEPS),
        partial(write_row, SQLITE_WORKFLOW_RUNS),
    )


def _postgresql_workflow_stores(request: pytest.FixtureRequest) -> _WorkflowStores:
    loop_thread: EventLoopThread = request.getfixturevalue("event_loop_thread")
    url = request.getfixturevalue("postgresql_url")
    limits = PostgresqlLimits()
    migrate_to_head(url, limits)
    engine = build_engine(url, limits)
    request.addfinalizer(lambda: loop_thread.run_until_complete(engine.dispose()))

    async def insert_row(table: Table, row: dict[str, Any]) -> None:
        async with engine.begin() as connection:
            await connection.execute(insert(table).values(row))

    def write_row(table: Table, row: dict[str, Any]) -> None:
        loop_thread.run_until_complete(insert_row(table, row))

    return _WorkflowStores(
        SyncWorkflowRunStore(PostgresqlWorkflowRunStore(engine), loop_thread),
        SyncExecutorHeartbeatStore(PostgresqlExecutorHeartbeatStore(engine), loop_thread),
        partial(write_row, POSTGRESQL_WORKFLOW_STEPS),
        partial(write_row, POSTGRESQL_WORKFLOW_RUNS),
    )


@pytest.fixture(
    params=[_sqlite_workflow_stores, _postgresql_workflow_stores], ids=["sqlite", "postgresql"]
)
def _workflow_stores(request: pytest.FixtureRequest) -> _WorkflowStores:
    stores: _WorkflowStores = request.param(request)
    return stores


@pytest.fixture()
def workflow_run_store(_workflow_stores: _WorkflowStores) -> WorkflowRunStore:
    return _workflow_stores.runs


@pytest.fixture()
def heartbeat_store(_workflow_stores: _WorkflowStores) -> ExecutorHeartbeatStore:
    return _workflow_stores.heartbeats


@pytest.fixture()
def write_workflow_step_row(_workflow_stores: _WorkflowStores) -> Callable[[dict[str, Any]], None]:
    """Inserts a row into ``workflow_steps`` with no check, as a newer process could."""
    return _workflow_stores.write_step_row


@pytest.fixture()
def write_workflow_run_row(_workflow_stores: _WorkflowStores) -> Callable[[dict[str, Any]], None]:
    """Inserts a row into ``workflow_runs`` with no check, so a test chooses its
    ``created_at``."""
    return _workflow_stores.write_run_row


_SMALL_LOG_CAP = LogCap(head_lines=2, tail_lines=3)


def _capped_sqlite_run_store(database_url: str, request: pytest.FixtureRequest) -> DurableRunStore:
    return SqliteRunStore(database_url, _SMALL_LOG_CAP)


def _capped_postgresql_run_store(
    database_url: str, request: pytest.FixtureRequest
) -> DurableRunStore:
    return _build_postgresql_run_store(request, _SMALL_LOG_CAP)


@pytest.fixture(
    params=[_capped_sqlite_run_store, _capped_postgresql_run_store],
    ids=["sqlite", "postgresql"],
)
def capped_run_store(request: pytest.FixtureRequest, database_url: str) -> DurableRunStore:
    """Keeps two lines at the head of an attempt and three at the tail."""
    store: DurableRunStore = request.param(database_url, request)
    return store


class _Warehouses(NamedTuple):
    """Both halves of one backend, matched.

    Private, and exposed through the two fixtures below rather than imported: a
    test module cannot import this conftest, because `--import-mode=importlib`
    resolves every `tests/` directory to the bare module `tests`.
    """

    networks: NetworkWarehouse
    projects: ProjectWarehouse
    workflows: WorkflowWarehouse
    views: ViewWarehouse

    keeps_every_version: bool
    """False for a backend storing one version and no genealogy, which the contract
    exempts from the run-authored version guarantees."""

    records_a_rename_version: bool
    """True for a backend that writes a version into each network's history when its
    project is renamed."""

    open_projects_again: Callable[[], ProjectWarehouse]
    """Opens the same warehouse again through its factory, as a new process would."""

    open_views_again: Callable[[], ViewWarehouse]
    """A second view warehouse over the same storage, for a save that overtakes
    another's."""

    writes_json_records: bool = True
    """True for a backend that writes each network's current version under its root as
    the JSON record and parquet partitions that ``NON_VERSIONED`` reads."""

    stores_series: bool = True
    """False for a backend that does not yet store a series or take a handover, which
    skips every test that needs one."""

    renames_networks: bool = True
    """False for a backend that refuses a network rename, which the rename tests assert."""

    record_run: Callable[[str], None] = lambda run_id: None
    """Records a run for a run's save to name, on a backend whose versions must name a
    run its run store holds."""

    writes_series_inline: bool = True
    """False for a backend whose stored document holds every series apart, as its length,
    however short. Every backend here does, because ``max_inline_series_length`` keeps
    none by default; a deployment that raises it keeps a short series in the document, which
    ``test_series_codec`` covers."""

    keeps_run_values: bool = True
    """False for a backend that keeps no run values, which the run values tests assert."""

    stores_series_aggregates: bool = True
    """False for a backend that works each series aggregate out where it keeps the values,
    rather than keeping it beside them."""

    reads_a_series_at_a_write: bool = True
    """False for a backend whose write cannot read the series the version will hold, so a
    figure over one is stored as not worked out for the filling job to answer."""

    corrupt_a_network: Callable[[NetworkKey], None] | None = None
    """Leaves the stored document of a network unreadable. None for a backend that stores
    rows, not documents."""

    overwrite_a_network_document: Callable[[NetworkKey, Any], None] | None = None
    """Stores the given JSON value as a network's document. None for a backend that stores
    rows, not documents."""

    update_index: Callable[[], None] = lambda: None
    """Brings git's index file in step with a ref moved outside the warehouse, which its
    project counts read as they stand."""


def _build_file_storage(root: Path, kind: WarehouseKind) -> StorageConfig:
    return StorageConfig(root_path=str(root), warehouse_kind=kind)


def _open_projects(storage: StorageConfig) -> ProjectWarehouse:
    return build_warehouse(build_warehouse_dependencies(storage)).projects


def _json_warehouses(root: Path) -> _Warehouses:
    networks = JsonNetworkWarehouse(root)
    workflows = JsonWorkflowWarehouse(
        root, partial(has_json_project, root), networks.rename_every_pending_project
    )
    projects = JsonProjectWarehouse(root, networks, workflows)
    return _Warehouses(
        networks,
        projects,
        workflows,
        keeps_every_version=False,
        writes_series_inline=False,
        records_a_rename_version=False,
        open_projects_again=partial(
            _open_projects, _build_file_storage(root, WarehouseKind.NON_VERSIONED)
        ),
        corrupt_a_network=partial(_corrupt_a_json_network, root),
        overwrite_a_network_document=partial(_overwrite_a_json_network_document, root),
        views=JsonViewWarehouse(root, networks),
        open_views_again=lambda: JsonViewWarehouse(root, networks),
    )


def _corrupt_a_json_network(root: Path, key: NetworkKey) -> None:
    build_network_record_path(root, key.project, key.name).write_text("{")


def _overwrite_a_json_network_document(root: Path, key: NetworkKey, document: Any) -> None:
    path = build_network_record_path(root, key.project, key.name)
    path.write_text(json.dumps({**json.loads(path.read_text()), "network": document}))


def _corrupt_a_git_network(root: Path, key: NetworkKey) -> None:
    _commit_a_git_network_blob(root, key, b"{")


def _overwrite_a_git_network_document(root: Path, key: NetworkKey, document: Any) -> None:
    _commit_a_git_network_blob(root, key, json.dumps(document).encode())


def _commit_a_git_network_blob(root: Path, key: NetworkKey, blob: bytes) -> None:
    project_segment, name_segment = encode_project_segment(key.project), encode_segment(key.name)
    ref = GitJsonNetworkWarehouse.build_network_current_ref(project_segment, name_segment)
    parent = _git.find_ref_sha(root, ref)
    assert parent is not None
    tree = _git.write_tree(root, {f"{name_segment}.json": _git.write_object(root, blob)})
    commit = _git.commit_tree(root, tree, parent, "corrupt", "", 2)
    _git.update_refs(root, [_git.RefUpdate(ref, commit, parent)])


def _git_warehouses(root: Path) -> _Warehouses:
    networks = GitJsonNetworkWarehouse(root)
    workflows = GitJsonWorkflowWarehouse(
        root, partial(has_git_project_record, root), networks.rename_every_pending_project
    )
    projects = GitJsonProjectWarehouse(root, networks, workflows)
    return _Warehouses(
        networks,
        projects,
        workflows,
        keeps_every_version=True,
        writes_series_inline=False,
        records_a_rename_version=True,
        open_projects_again=partial(_open_projects, _build_file_storage(root, WarehouseKind.GIT)),
        corrupt_a_network=partial(_corrupt_a_git_network, root),
        overwrite_a_network_document=partial(_overwrite_a_git_network_document, root),
        update_index=networks.update_index,
        views=JsonViewWarehouse(root, networks),
        open_views_again=lambda: JsonViewWarehouse(root, networks),
    )


def _postgresql_warehouses(root: Path, request: pytest.FixtureRequest) -> _Warehouses:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=request.getfixturevalue("postgresql_url")),
        root_path=str(root),
    )
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    request.addfinalizer(warehouse.stop)
    return _Warehouses(
        warehouse.networks,
        warehouse.projects,
        warehouse.workflows,
        keeps_every_version=True,
        records_a_rename_version=False,
        open_projects_again=partial(_open_postgresql_projects, storage, request),
        writes_json_records=False,
        renames_networks=False,
        record_run=request.getfixturevalue("record_postgresql_run"),
        writes_series_inline=False,
        keeps_run_values=False,
        views=warehouse.views,
        open_views_again=partial(_open_postgresql_views, storage, request),
        stores_series_aggregates=False,
        reads_a_series_at_a_write=False,
    )


def _open_postgresql_views(storage: StorageConfig, request: pytest.FixtureRequest) -> ViewWarehouse:
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    request.addfinalizer(warehouse.stop)
    return warehouse.views


def _open_postgresql_projects(
    storage: StorageConfig, request: pytest.FixtureRequest
) -> ProjectWarehouse:
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    request.addfinalizer(warehouse.stop)
    return warehouse.projects


def _through_the_async_form(
    build_backend: Callable[[Path], _Warehouses], kind: WarehouseKind
) -> Callable[[Path, pytest.FixtureRequest], _Warehouses]:
    def build(root: Path, request: pytest.FixtureRequest) -> _Warehouses:
        built = build_backend(root)
        loop_thread: EventLoopThread = request.getfixturevalue("event_loop_thread")
        networks = SyncNetworkWarehouse(ThreadedNetworkWarehouse(built.networks), loop_thread)
        projects = SyncProjectWarehouse(ThreadedProjectWarehouse(built.projects), loop_thread)
        workflows = SyncWorkflowWarehouse(ThreadedWorkflowWarehouse(built.workflows), loop_thread)
        views = SyncViewWarehouse(ThreadedViewWarehouse(built.views), loop_thread)
        return built._replace(
            networks=networks,
            projects=projects,
            workflows=workflows,
            views=views,
            open_projects_again=partial(
                _open_projects_through_the_async_form, _build_file_storage(root, kind), loop_thread
            ),
        )

    return build


def _open_projects_through_the_async_form(
    storage: StorageConfig, loop_thread: EventLoopThread
) -> ProjectWarehouse:
    return SyncProjectWarehouse(
        build_async_warehouse(build_warehouse_dependencies(storage)).projects, loop_thread
    )


def _directly(
    build_backend: Callable[[Path], _Warehouses],
) -> Callable[[Path, pytest.FixtureRequest], _Warehouses]:
    return lambda root, request: build_backend(root)


@pytest.fixture(
    params=[
        _directly(_json_warehouses),
        _directly(_git_warehouses),
        _through_the_async_form(_json_warehouses, WarehouseKind.NON_VERSIONED),
        _through_the_async_form(_git_warehouses, WarehouseKind.GIT),
        _postgresql_warehouses,
    ],
    ids=["json", "git", "json-through-async", "git-through-async", "postgresql"],
)
def _both_warehouses(request: pytest.FixtureRequest, tmp_path: Path) -> _Warehouses:
    """A new backend joins the contract suite by joining `params`, as a callable
    taking the root it may write under."""
    built: _Warehouses = request.param(tmp_path, request)
    return built


@pytest.fixture()
def networks(_both_warehouses: _Warehouses) -> NetworkWarehouse:
    return _both_warehouses.networks


@pytest.fixture()
def projects(_both_warehouses: _Warehouses) -> ProjectWarehouse:
    """The project warehouse matching `networks`."""
    return _both_warehouses.projects


@pytest.fixture()
def workflows(_both_warehouses: _Warehouses) -> WorkflowWarehouse:
    """The workflow warehouse matching `networks` and `projects`."""
    return _both_warehouses.workflows


@pytest.fixture()
def views(_both_warehouses: _Warehouses) -> ViewWarehouse:
    """The view warehouse matching `networks` and `projects`."""
    return _both_warehouses.views


@pytest.fixture()
def open_views_again(_both_warehouses: _Warehouses) -> Callable[[], ViewWarehouse]:
    return _both_warehouses.open_views_again


@pytest.fixture()
def keeps_every_version(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.keeps_every_version


@pytest.fixture()
def records_a_rename_version(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.records_a_rename_version


@pytest.fixture()
def writes_json_records(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.writes_json_records


@pytest.fixture()
def renames_networks(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.renames_networks


@pytest.fixture()
def record_run(_both_warehouses: _Warehouses) -> Callable[[str], None]:
    return _both_warehouses.record_run


@pytest.fixture()
def writes_series_inline(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.writes_series_inline


@pytest.fixture()
def open_projects_again(_both_warehouses: _Warehouses) -> Callable[[], ProjectWarehouse]:
    return _both_warehouses.open_projects_again


@pytest.fixture()
def keeps_run_values(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.keeps_run_values


@pytest.fixture()
def corrupt_a_network(_both_warehouses: _Warehouses) -> Callable[[NetworkKey], None]:
    if _both_warehouses.corrupt_a_network is None:
        pytest.skip("this backend stores rows, not documents")
    return _both_warehouses.corrupt_a_network


@pytest.fixture()
def overwrite_a_network_document(
    _both_warehouses: _Warehouses,
) -> Callable[[NetworkKey, Any], None]:
    if _both_warehouses.overwrite_a_network_document is None:
        pytest.skip("this backend stores rows, not documents")
    return _both_warehouses.overwrite_a_network_document


@pytest.fixture()
def update_index(_both_warehouses: _Warehouses) -> Callable[[], None]:
    return _both_warehouses.update_index


@pytest.fixture()
def needs_series(_both_warehouses: _Warehouses) -> None:
    if not _both_warehouses.stores_series:
        pytest.skip("this backend stores no series yet")


@pytest.fixture()
def reads_a_series_at_a_write(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.reads_a_series_at_a_write


@pytest.fixture()
def stores_series_aggregates(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.stores_series_aggregates


@dataclass(frozen=True)
class SolvedFixture:
    """What a solve left behind, as the warehouse is given it: one handover holding a
    topology document and one parquet object."""

    handover: NetworkHandover
    store: InMemoryObjectStore


def _solved_topology(
    status: NetworkStatus,
    metadata: dict[str, Any],
    timesteps: tuple[str, ...],
    statics: list[dict[str, Any]],
    framework_name: str,
) -> dict[str, Any]:
    return {
        "name": "baseline",
        "project_name": "acme",
        "framework_name": framework_name,
        "status": status.value,
        "metadata": metadata,
        "timesteps": list(timesteps),
        "parameters": statics,
    }


def _build_solved_handover(
    series: dict[str, tuple[float, ...]] | None = None,
    *,
    component: str = "gas",
    component_type: str = "Generator",
    status: NetworkStatus = NetworkStatus.SUCCEEDED,
    metadata: dict[str, Any] | None = None,
    timesteps: tuple[str, ...] = (),
    statics: list[dict[str, Any]] | None = None,
    store: InMemoryObjectStore | None = None,
    prefix: str = "handover/job-1/0/output",
    framework_name: str = "pypsa",
    run_values: list[tuple[Any, ...]] | None = None,
    run_values_columns: tuple[str, ...] = RUN_VALUES_COLUMNS,
    computed_measures: tuple[str, ...] | None = None,
) -> SolvedFixture:
    """The output handover a solve writes, without running one. ``run_values`` are rows
    in ``run_values_columns``, and a row shorter than those holds NULL in the rest; given,
    the handover holds a run values object, which names ``computed_measures`` as computed
    when they are given."""
    import duckdb
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    held = store or InMemoryObjectStore()
    handover = NetworkHandover(
        held,
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
        run_values=None if run_values is None else ObjectKey(f"{prefix}/run_values.parquet"),
    )
    document = _solved_topology(status, metadata or {}, timesteps, statics or [], framework_name)
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    rows = [
        (component_type, component, attribute, index, value)
        for attribute, values in (series or {}).items()
        for index, value in enumerate(values)
    ]
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        connection.execute(
            "CREATE TABLE solved (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        if rows:
            connection.executemany("INSERT INTO solved VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY (SELECT * FROM solved) TO '{SERIES_URL}' (FORMAT PARQUET)")
        if run_values is not None:
            _write_run_values(connection, run_values, run_values_columns, computed_measures)
    return SolvedFixture(handover, held)


_RUN_VALUE_TYPES = {"timestep_index": "INTEGER", "value": "DOUBLE"}


def _write_run_values(
    connection: Any,
    rows: list[tuple[Any, ...]],
    columns: tuple[str, ...],
    computed_measures: tuple[str, ...] | None,
) -> None:
    from tz_ps_duckdb_filesystem import RUN_VALUES_URL
    from tz_ps_models import COMPUTED_MEASURES_KEY

    declared = ", ".join(f"{name} {_RUN_VALUE_TYPES.get(name, 'VARCHAR')}" for name in columns)
    connection.execute(f"CREATE TABLE run_values ({declared})")
    if rows:
        connection.executemany(
            f"INSERT INTO run_values VALUES ({', '.join('?' * len(columns))})",
            [(*row, *[None] * (len(columns) - len(row))) for row in rows],
        )
    metadata = (
        ""
        if computed_measures is None
        else f", KV_METADATA {{{COMPUTED_MEASURES_KEY}: '{','.join(computed_measures)}'}}"
    )
    connection.execute(
        f"COPY (SELECT * FROM run_values) TO '{RUN_VALUES_URL}' (FORMAT PARQUET{metadata})"
    )


@pytest.fixture()
def build_solved_handover() -> Callable[..., SolvedFixture]:
    """The factory reaches a test as a fixture, because a test module cannot import
    this conftest: ``--import-mode=importlib`` resolves every ``tests/`` directory to
    the bare module ``tests``.
    """
    return _build_solved_handover


@pytest.fixture()
def extracted(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every entry the git backend extracts out of a commit from now on."""
    names: list[str] = []
    extract = _git.extract_blobs

    def _record(root: Path, commit_sha: str, destinations: dict[str, Path]) -> None:
        names.extend(destinations)
        extract(root, commit_sha, destinations)

    monkeypatch.setattr(_git, "extract_blobs", _record)
    return names


def _is_in_the_group_of(file: str, component_name: str) -> bool:
    found = find_group_file(file)
    return found is not None and found.group == calculate_group(component_name, found.count)


@pytest.fixture()
def is_in_the_group_of() -> Callable[[str, str], bool]:
    """Whether a file's name puts it in the group the component hashes to."""
    return _is_in_the_group_of


@pytest.fixture()
def corrupt_every_file_of_another_group(tmp_path: Path) -> Callable[[str, str], int]:
    """Writes over each file of an attribute's partition that the component's group does not
    name, and answers how many. Each file keeps its mtime, so the git mirror still holds the
    version it published."""

    def _corrupt(attribute: str, component_name: str) -> int:
        corrupted = 0
        for file in tmp_path.rglob(f"attribute={attribute}/*.parquet"):
            if ".git" in file.parts or _is_in_the_group_of(file.name, component_name):
                continue
            held = file.stat()
            file.write_bytes(b"not a parquet file")
            os.utime(file, ns=(held.st_atime_ns, held.st_mtime_ns))
            corrupted += 1
        return corrupted

    return _corrupt
