from __future__ import annotations

import os
import tempfile
from pathlib import Path

import pytest
from embedded_postgres.postgres_server import PostgresServer
from tz_ps_testing.postgresql import build_server_url, create_test_database, run_embedded_server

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
