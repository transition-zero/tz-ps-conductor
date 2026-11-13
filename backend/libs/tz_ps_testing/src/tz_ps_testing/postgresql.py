from __future__ import annotations

import asyncio
import os
import shutil
import tempfile
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from embedded_postgres._commands import POSTGRES_BIN_PATH
from embedded_postgres.postgres_server import PostgresServer, get_server
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import POSTGRESQL_SCHEME


@contextmanager
def run_embedded_server() -> Iterator[PostgresServer]:
    # Not under tmp_path: on Windows, Python 3.13 makes its 0o700 folders unreadable to initdb.
    # Under /tmp, not $TMPDIR: the socket lives beside the data, and a macOS $TMPDIR is too long.
    root = Path("/tmp") if os.name == "posix" else Path(tempfile.gettempdir())
    folder = root / f"tz-ps-pg-{uuid.uuid4().hex[:12]}"
    folder.mkdir()
    server = get_server(folder / "data", cleanup_mode="delete")
    try:
        yield server
    finally:
        server.cleanup()
        shutil.rmtree(folder, ignore_errors=True)


def build_server_url(server: PostgresServer) -> URL:
    return make_url(server.get_uri()).set(drivername=POSTGRESQL_SCHEME, password=None)


def get_server_program(name: str) -> str:
    """A program of the embedded server's own, such as `psql` or `pg_dump`, which is of
    its version whatever is on PATH."""
    found = shutil.which(name, path=str(POSTGRES_BIN_PATH))
    if found is None:
        raise FileNotFoundError(f"no {name} in {POSTGRES_BIN_PATH}")
    return found


def build_libpq_url(url: str) -> str:
    """The url as `psql` and `pg_dump` take it: without the `+asyncpg` driver."""
    return make_url(url).set(drivername="postgresql").render_as_string(hide_password=False)


def create_test_database(server: URL) -> Iterator[str]:
    """Yields the url of an empty database, and drops it when resumed."""
    database = f"test_{uuid.uuid4().hex}"
    _run_as_administrator(server, f'CREATE DATABASE "{database}"')
    yield server.set(database=database).render_as_string(hide_password=False)
    _run_as_administrator(server, f'DROP DATABASE "{database}" WITH (FORCE)')


def _run_as_administrator(server: URL, statement: str) -> None:
    async def run() -> None:
        # CREATE DATABASE refuses to run inside a transaction.
        engine = create_async_engine(server, isolation_level="AUTOCOMMIT", poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                await connection.exec_driver_sql(statement)
        finally:
            await engine.dispose()

    asyncio.run(run())
