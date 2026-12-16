from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

import pytest
import tz_ps_durable_runner
from embedded_postgres.postgres_server import PostgresServer
from tz_ps_testing.postgresql import (
    build_libpq_environment,
    build_libpq_url,
    build_server_url,
    create_test_database,
    get_server_program,
    run_embedded_server,
)

# A Unix socket path holds about 104 bytes on macOS and 108 on Linux.
LONG_SEGMENT = "d" * 40


@pytest.mark.skipif(os.name != "posix", reason="the limit is a Unix socket path's")
def test_the_server_starts_when_the_temp_directory_and_home_are_long(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    long_temp = tmp_path.joinpath(*[LONG_SEGMENT] * 3)
    long_temp.mkdir(parents=True)
    monkeypatch.setattr(tempfile, "tempdir", str(long_temp))
    # PostgresServer fixes runtime_path from HOME at import, so a long HOME makes it long.
    monkeypatch.setattr(PostgresServer, "runtime_path", long_temp / "runtime")

    # Act
    with run_embedded_server() as server:
        databases = create_test_database(build_server_url(server))
        url = next(databases)
        next(databases, None)

    # Assert
    assert url.startswith("postgresql")


def test_the_libpq_environment_drops_the_host_address_and_keeps_the_rest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv("PGHOSTADDR", "127.0.0.1")
    monkeypatch.setenv("PGCONNECT_TIMEOUT", "5")

    # Act
    environment = build_libpq_environment()

    # Assert
    assert "PGHOSTADDR" not in environment
    assert environment["PGCONNECT_TIMEOUT"] == "5"
    assert os.environ["PGHOSTADDR"] == "127.0.0.1"


@pytest.mark.skipif(os.name != "posix", reason="the server listens on a Unix socket")
def test_the_server_is_reached_when_the_host_address_names_another_server(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv("PGHOSTADDR", "127.0.0.1")

    # Act
    with run_embedded_server() as server:
        databases = create_test_database(build_server_url(server))
        url = next(databases)
        next(databases, None)

    # Assert
    assert url.startswith("postgresql")


def test_a_test_database_is_dropped_when_the_stop_before_it_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    def refuse_to_stop() -> None:
        raise RuntimeError("the runtime did not stop")

    monkeypatch.setattr(tz_ps_durable_runner, "stop_durable_runtime", refuse_to_stop)
    with run_embedded_server() as server:
        server_url = build_server_url(server)
        databases = create_test_database(server_url)
        next(databases)

        # Act
        with pytest.raises(RuntimeError, match="did not stop"):
            next(databases, None)

        # Assert
        assert _list_test_databases(server_url) == []


def _list_test_databases(server_url: str) -> list[str]:
    result = subprocess.run(
        [
            get_server_program("psql"),
            "--no-psqlrc",
            "--tuples-only",
            "--no-align",
            "--command=SELECT datname FROM pg_database WHERE datname LIKE 'test\\_%'",
            build_libpq_url(server_url),
        ],
        check=True,
        capture_output=True,
        text=True,
        env=build_libpq_environment(),
    )
    return result.stdout.split()
