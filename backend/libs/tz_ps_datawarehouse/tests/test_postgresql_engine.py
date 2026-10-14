from __future__ import annotations

import asyncio
import subprocess
import threading
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager

import pytest
from embedded_postgres._commands import POSTGRES_BIN_PATH
from embedded_postgres.postgres_server import PostgresServer
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, StorageTimeoutError, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.event_loop_thread import EventLoopThread
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_engine, migrate_to_head
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sync_wrappers import SyncProjectWarehouse
from tz_ps_models import ProjectModel

_SHORT_COMMAND_SECONDS = 0.5
_LOCK_HELD_SECONDS = 10.0
"""Longer than the command timeout, and short enough that a missing timeout fails the test
rather than stopping it."""


def _restart(server: PostgresServer) -> None:
    """``pg_ctl restart`` keeps the server's socket and port, so its URL stays the same."""
    subprocess.run(
        [str(POSTGRES_BIN_PATH / "pg_ctl"), "-D", str(server.pgdata), "-w", "-m", "fast"]
        + ["-l", str(server.log), "restart"],
        check=True,
        capture_output=True,
        user=server.system_user,
    )
    # The server's handle stops only the process it knows of when the test ends.
    server.ensure_postgres_running()


def test_a_call_after_the_server_restarts_succeeds(
    restartable_postgresql_server: PostgresServer, restartable_postgresql_url: str
) -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=restartable_postgresql_url
    )
    with ExitStack() as running:
        warehouse = build_warehouse(storage)
        running.callback(warehouse.stop)
        warehouse.projects.create(ProjectModel(name="acme"))
        _restart(restartable_postgresql_server)

        # Act
        record = warehouse.projects.get("acme")

    # Assert
    assert record.project.name == "acme"


@contextmanager
def _hold_a_lock_on_every_project(url: str) -> Iterator[None]:
    is_held, release = threading.Event(), threading.Event()
    holder = threading.Thread(
        target=lambda: asyncio.run(_lock_the_project_table(url, is_held, release)), daemon=True
    )
    holder.start()
    assert is_held.wait(timeout=10)
    try:
        yield
    finally:
        release.set()
        holder.join(timeout=10)


async def _lock_the_project_table(
    url: str, is_held: threading.Event, release: threading.Event
) -> None:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.begin() as connection:
            await connection.execute(text("LOCK TABLE project IN ACCESS EXCLUSIVE MODE"))
            is_held.set()
            await asyncio.to_thread(release.wait, _LOCK_HELD_SECONDS)
    finally:
        await engine.dispose()


def test_a_statement_that_waits_on_a_lock_fails_after_the_command_timeout(
    postgresql_url: str,
) -> None:
    # Arrange
    migrate_to_head(postgresql_url)
    engine = build_engine(postgresql_url, command_seconds=_SHORT_COMMAND_SECONDS)
    with EventLoopThread() as loop_thread, _hold_a_lock_on_every_project(postgresql_url):
        projects = SyncProjectWarehouse(PostgresqlProjectWarehouse(engine), loop_thread)
        started = time.monotonic()

        # Act
        with pytest.raises(StorageTimeoutError):
            projects.exists("acme")
        waited = time.monotonic() - started
        loop_thread.run_until_complete(engine.dispose())

    # Assert
    assert waited < _LOCK_HELD_SECONDS
