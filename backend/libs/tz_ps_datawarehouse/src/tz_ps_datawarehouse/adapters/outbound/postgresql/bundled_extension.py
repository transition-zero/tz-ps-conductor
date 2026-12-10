"""The desktop installer's bundle is read-only (an AppImage) or signed (macOS), so a
session that finds the bundled folder loads from it and never installs or downloads."""

from __future__ import annotations

import sys
import threading
from pathlib import Path

import duckdb

from tz_ps_datawarehouse._sql import encode_sql_literal

BUNDLED_EXTENSIONS = Path(sys.prefix) / "duckdb-extensions"
"""Filled by ``desktop/scripts/payload.ts``."""

# Windows refuses to move a downloaded extension over a file another install is writing or
# a connection has loaded, and the read fails with "Could not move file: Access is denied".
_INSTALL_LOCK = threading.Lock()


def load_postgres(
    connection: duckdb.DuckDBPyConnection, bundled: Path = BUNDLED_EXTENSIONS
) -> None:
    if bundled.is_dir():
        # Left on, a LOAD that misses the bundled file downloads it instead of failing.
        connection.execute("SET autoinstall_known_extensions = false")
        connection.execute(f"SET extension_directory = {encode_sql_literal(bundled.as_posix())}")
    else:
        _install_postgres(connection)
    connection.execute("LOAD postgres")


def _install_postgres(connection: duckdb.DuckDBPyConnection) -> None:
    with _INSTALL_LOCK:
        if _is_postgres_installed(connection):
            return
        try:
            connection.execute("INSTALL postgres")
        except duckdb.IOException:
            # Another process may have installed it first.
            if not _is_postgres_installed(connection):
                raise


def _is_postgres_installed(connection: duckdb.DuckDBPyConnection) -> bool:
    row = connection.execute(
        "SELECT installed FROM duckdb_extensions() WHERE extension_name = 'postgres_scanner'"
    ).fetchone()
    return row is not None and bool(row[0])
