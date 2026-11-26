from __future__ import annotations

import asyncio
import contextlib
import socket
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from typing import Any

import pytest
from embedded_postgres._commands import POSTGRES_BIN_PATH
from embedded_postgres.postgres_server import PostgresServer
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    Persistence,
    PostgresqlLimits,
    StorageConfig,
    StorageTimeoutError,
    Warehouse,
    WarehouseKind,
    build_persistence,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

_SHORT_SECONDS = 3.0
"""A limit applies to the warehouse's own statements as it starts, too: on a loaded CI
runner those took longer than 0.5 s."""
_LOCK_HELD_SECONDS = 10.0
"""Longer than a short limit, and short enough that a missing limit fails the test rather
than stopping it."""


def _restart(server: PostgresServer) -> None:
    """``pg_ctl restart`` keeps the server's socket and port, so its URL stays the same."""
    # A file, not a pipe: on Windows the new postmaster inherits pg_ctl's output handles, so
    # reading a pipe to its end waits until the server stops.
    with tempfile.TemporaryFile() as output:
        restarted = subprocess.run(
            [str(POSTGRES_BIN_PATH / "pg_ctl"), "-D", str(server.pgdata), "-w", "-m", "fast"]
            + ["-l", str(server.log), "restart"],
            stdout=output,
            stderr=subprocess.STDOUT,
            user=server.system_user,
        )
        output.seek(0)
        assert restarted.returncode == 0, output.read().decode(errors="replace")
    # The server's handle stops only the process it knows of when the test ends.
    server.ensure_postgres_running()


@contextmanager
def _start_warehouse(url: str, **limits: Any) -> Iterator[Warehouse]:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=url, limits=PostgresqlLimits(**limits)),
    )
    with ExitStack() as running:
        warehouse = build_warehouse(build_warehouse_dependencies(storage))
        running.callback(warehouse.stop)
        yield warehouse


def test_a_call_after_the_server_restarts_succeeds(
    restartable_postgresql_server: PostgresServer, restartable_postgresql_url: str
) -> None:
    # Arrange
    with _start_warehouse(restartable_postgresql_url) as warehouse:
        warehouse.projects.create(ProjectModel(name="acme"))
        _restart(restartable_postgresql_server)

        # Act
        record = warehouse.projects.get("acme")

    # Assert
    assert record.project.name == "acme"


@contextmanager
def _hold_a_lock_on(url: str, table: str) -> Iterator[threading.Event]:
    is_held, release = threading.Event(), threading.Event()
    holder = threading.Thread(
        target=lambda: asyncio.run(_lock_the_table(url, table, is_held, release)), daemon=True
    )
    holder.start()
    assert is_held.wait(timeout=10)
    try:
        yield release
    finally:
        release.set()
        holder.join(timeout=10)


async def _lock_the_table(
    url: str, table: str, is_held: threading.Event, release: threading.Event
) -> None:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.begin() as connection:
            await connection.execute(text(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE"))
            is_held.set()
            await asyncio.to_thread(release.wait, _LOCK_HELD_SECONDS)
    finally:
        await engine.dispose()


def test_a_statement_that_waits_on_a_lock_fails_after_the_configured_command_timeout(
    postgresql_url: str,
) -> None:
    # Arrange
    with (
        _start_warehouse(postgresql_url, command_timeout_seconds=_SHORT_SECONDS) as warehouse,
        _hold_a_lock_on(postgresql_url, "project"),
    ):
        started = time.monotonic()

        # Act
        with pytest.raises(StorageTimeoutError):
            warehouse.projects.exists("acme")
        waited = time.monotonic() - started

    # Assert
    assert waited < _LOCK_HELD_SECONDS


def test_a_call_longer_than_the_configured_call_timeout_fails(postgresql_url: str) -> None:
    # Arrange
    limits = {
        "command_timeout_seconds": 2 * _LOCK_HELD_SECONDS,
        "call_timeout_seconds": _SHORT_SECONDS,
    }
    with (
        _start_warehouse(postgresql_url, **limits) as warehouse,
        _hold_a_lock_on(postgresql_url, "project"),
    ):
        started = time.monotonic()

        # Act
        with pytest.raises(StorageTimeoutError):
            warehouse.projects.exists("acme")
        waited = time.monotonic() - started

    # Assert
    assert waited < _LOCK_HELD_SECONDS


_WAIT_SECONDS = 1.0
"""How long the lock is held after a store starts its read."""


@pytest.mark.parametrize(
    ("pool_size", "max_overflow", "is_full"), [(1, 0, True), (1, 1, False), (2, 0, False)]
)
def test_a_call_waits_for_a_pooled_connection_only_once_the_configured_pool_is_full(
    postgresql_url: str, pool_size: int, max_overflow: int, is_full: bool
) -> None:
    # Arrange
    limits = {"pool_size": pool_size, "max_overflow": max_overflow}
    with (
        _start_warehouse(
            postgresql_url, **limits, call_timeout_seconds=_LOCK_HELD_SECONDS
        ) as warehouse,
        _hold_a_lock_on(postgresql_url, "network") as release_the_lock,
    ):
        holder = threading.Thread(target=_list_networks_until_cancelled, args=(warehouse,))
        holder.start()
        _wait_until_a_statement_waits_on_a_lock(postgresql_url)
        releaser = threading.Timer(_WAIT_SECONDS, release_the_lock.set)
        releaser.start()
        started = time.monotonic()

        # Act
        warehouse.projects.exists("acme")
        waited = time.monotonic() - started

        holder.join(timeout=10)
        releaser.join()

    # Assert
    assert (waited > _WAIT_SECONDS / 2) is is_full


def _wait_until_a_statement_waits_on_a_lock(url: str) -> None:
    """The waiting statement holds a pooled connection."""
    asyncio.run(_poll_for_a_lock_wait(url))


async def _poll_for_a_lock_wait(url: str) -> None:
    # Autocommit: pg_stat_activity is read once per transaction.
    engine = create_async_engine(url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as connection:
            async with asyncio.timeout(10):
                while not (await connection.execute(text(_LOCK_WAITERS))).scalar_one():
                    await asyncio.sleep(0.02)
    finally:
        await engine.dispose()


_LOCK_WAITERS = (
    "SELECT count(*) > 0 FROM pg_stat_activity "
    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
)


def _list_networks_until_cancelled(warehouse: Warehouse) -> None:
    """Waits on the network table's lock, holding one pooled connection, until the call
    timeout cancels it."""
    with contextlib.suppress(StorageTimeoutError):
        warehouse.networks.list()


@contextmanager
def _start_persistence(url: str, **limits: Any) -> Iterator[Persistence]:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=url, limits=PostgresqlLimits(**limits)),
    )
    with ExitStack() as running:
        persistence = build_persistence(build_warehouse_dependencies(storage))
        running.callback(persistence.stop)
        yield persistence


_STORE_READS: dict[str, Callable[[Persistence], object]] = {
    "run-store": lambda persistence: persistence.run_store.exists("run-1"),
    "import-store": lambda persistence: persistence.import_store.list_pending_dispatches(),
    "workflow-run-store": lambda persistence: persistence.workflow_run_store.list_unowned_runs(0.0),
    "heartbeat-store": lambda persistence: persistence.heartbeat_store.list_live_executor_ids(0.0),
}


@pytest.mark.parametrize("read", _STORE_READS.values(), ids=_STORE_READS.keys())
def test_each_store_waits_for_the_one_connection_the_warehouse_holds(
    postgresql_url: str, read: Callable[[Persistence], object]
) -> None:
    # Arrange
    limits = {"pool_size": 1, "max_overflow": 0, "call_timeout_seconds": _LOCK_HELD_SECONDS}
    with (
        _start_persistence(postgresql_url, **limits) as persistence,
        _hold_a_lock_on(postgresql_url, "network") as release_the_lock,
    ):
        holder = threading.Thread(
            target=_list_networks_until_cancelled, args=(persistence.warehouse,)
        )
        holder.start()
        _wait_until_a_statement_waits_on_a_lock(postgresql_url)
        releaser = threading.Timer(_WAIT_SECONDS, release_the_lock.set)
        releaser.start()
        started = time.monotonic()

        # Act
        read(persistence)
        waited = time.monotonic() - started

        holder.join(timeout=10)
        releaser.join()

    # Assert
    assert waited > _WAIT_SECONDS / 2


@pytest.mark.parametrize("read", _STORE_READS.values(), ids=_STORE_READS.keys())
def test_stopping_the_persistence_stops_every_store(
    postgresql_url: str, read: Callable[[Persistence], object]
) -> None:
    # Arrange
    with _start_persistence(postgresql_url) as persistence:
        read(persistence)

        # Act
        persistence.stop()

        # Assert
        with pytest.raises(RuntimeError, match="outside the loop's with block"):
            read(persistence)


@pytest.mark.parametrize(
    "failing_step",
    [
        "tz_ps_datawarehouse.adapters.outbound.postgresql.import_store.build_postgresql_import_store",
        "tz_ps_datawarehouse.adapters.outbound.postgresql.run_store.build_postgresql_run_store",
    ],
)
def test_a_persistence_that_fails_to_build_leaves_no_loop_thread(
    postgresql_url: str, failing_step: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(failing_step, _fail_to_build)
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
    )
    before = _count_loop_threads()

    # Act
    with pytest.raises(OSError, match=_BUILD_FAILURE):
        build_persistence(build_warehouse_dependencies(storage))

    # Assert
    assert _count_loop_threads() == before


_BUILD_FAILURE = "the storage root cannot be opened"


def _fail_to_build(*arguments: Any) -> None:
    raise OSError(_BUILD_FAILURE)


def _count_loop_threads() -> int:
    return sum(1 for thread in threading.enumerate() if thread.name == "tz-ps-warehouse-loop")


@contextmanager
def _start_a_server_that_never_answers() -> Iterator[str]:
    """The operating system completes each connect, and nothing ever reads or replies."""
    with socket.create_server(("127.0.0.1", 0)) as listener:
        port = listener.getsockname()[1]
        yield f"postgresql+asyncpg://composer@127.0.0.1:{port}/composer"


def test_a_start_against_a_server_that_never_answers_fails_after_the_connect_timeout() -> None:
    # Arrange
    with _start_a_server_that_never_answers() as url:
        storage = StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(
                url=url, limits=PostgresqlLimits(connect_timeout_seconds=_SHORT_SECONDS)
            ),
        )
        started = time.monotonic()

        # Act
        with pytest.raises(TimeoutError):
            build_warehouse(build_warehouse_dependencies(storage))
        waited = time.monotonic() - started

    # Assert
    assert waited < _LOCK_HELD_SECONDS
