from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import SplitResult, parse_qsl, urlencode, urlsplit

from embedded_postgres._commands import POSTGRES_BIN_PATH
from embedded_postgres.postgres_server import PostgresServer, get_server
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import (
    LIBPQ_SCHEME,
    POSTGRESQL_SCHEME,
)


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


def build_server_url(server: PostgresServer) -> str:
    return _build_url(urlsplit(server.get_uri())._replace(scheme=POSTGRESQL_SCHEME))


def get_server_program(name: str) -> str:
    """A program of the embedded server's own, such as `psql` or `pg_dump`, which is of
    its version whatever is on PATH."""
    found = shutil.which(name, path=str(POSTGRES_BIN_PATH))
    if found is None:
        raise FileNotFoundError(f"no {name} in {POSTGRES_BIN_PATH}")
    return found


def build_libpq_url(url: str) -> str:
    """The url as `psql` and `pg_dump` take it: without the `+asyncpg` driver."""
    # Not urlunsplit, which drops the "//" of a Unix socket url that names no host.
    _, _, rest = url.partition(":")
    return f"{LIBPQ_SCHEME}:{rest}"


def create_test_database(server_url: str) -> Iterator[str]:
    """Yields the url of an empty database, and drops it when resumed.

    The process's durable runtime is stopped before the drop, whichever database it is on: a
    test can ask for its database after the fixture that stops the runtime is set up, and a
    DBOS whose database is gone retries it for good.
    """
    # Imported here: this module is read by suites that start no durable runtime.
    from tz_ps_durable_runner import stop_durable_runtime

    database = f"test_{uuid.uuid4().hex}"
    _run_as_administrator(server_url, f'CREATE DATABASE "{database}"')
    yield _build_url(urlsplit(server_url)._replace(path=f"/{database}"))
    try:
        stop_durable_runtime()
    finally:
        _run_as_administrator(server_url, f'DROP DATABASE "{database}" WITH (FORCE)')


def build_libpq_environment() -> dict[str, str]:
    """The environment for a `psql` call. libpq reads `PGHOSTADDR` as a parameter the url
    never sets, and then connects by address instead of to the url's socket directory."""
    return {name: value for name, value in os.environ.items() if name != "PGHOSTADDR"}


def _build_url(parts: SplitResult) -> str:
    # Rendered rather than urlunsplit: that drops the "//" of a socket url whose authority
    # is empty, and the query carries the socket directory, which must stay encoded.
    query = urlencode(dict(parse_qsl(parts.query)))
    return f"{parts.scheme}://{parts.netloc}{parts.path}" + (f"?{query}" if query else "")


def _run_as_administrator(server_url: str, statement: str) -> None:
    # Through psql, not a connection of our own: CREATE DATABASE refuses to run inside a
    # transaction, and psql runs each --command outside one.
    # Output is not captured, so PostgreSQL's own error reaches pytest when psql exits
    # non-zero; CalledProcessError names only the command and the status.
    subprocess.run(
        [
            get_server_program("psql"),
            "--quiet",
            # psql applies ~/.psqlrc after the command line, so a setting there would
            # change how these statements run on a developer's machine.
            "--no-psqlrc",
            "--set=ON_ERROR_STOP=1",
            f"--command={statement}",
            build_libpq_url(server_url),
        ],
        check=True,
        env=build_libpq_environment(),
    )
