"""DuckDB's ``postgres`` extension, from the folder the desktop installer carries when
there is one. That bundle is read-only (an AppImage) or signed (macOS), so a session that
finds the folder loads from it and never installs or downloads."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import TYPE_CHECKING

from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal

if TYPE_CHECKING:
    import duckdb

BUNDLED_EXTENSIONS = Path(sys.prefix) / "duckdb-extensions"
"""Filled by ``desktop/scripts/payload.ts``."""


def load_postgres(
    connection: duckdb.DuckDBPyConnection, bundled: Path = BUNDLED_EXTENSIONS
) -> None:
    """Without the folder, ``INSTALL`` downloads the extension into the home folder the
    first time a machine runs it, and reads nothing from the network after that."""
    if bundled.is_dir():
        # On, a LOAD that misses the bundled file downloads it rather than failing.
        connection.execute("SET autoinstall_known_extensions = false")
        connection.execute(f"SET extension_directory = {encode_sql_literal(bundled.as_posix())}")
    else:
        connection.execute("INSTALL postgres")
    connection.execute("LOAD postgres")
