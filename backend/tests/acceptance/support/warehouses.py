from __future__ import annotations

import shutil
import subprocess
import zipfile
from enum import StrEnum
from pathlib import Path

from embedded_postgres._commands import POSTGRES_BIN_PATH
from sqlalchemy.engine import make_url
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "before_snapshot_weightings"
PROJECT = "before-weightings"
NETWORK = "baseline"
SERIES = {("Load", "demand", "p_set"): (10.0, 20.0, 30.0, 40.0)}
"""What `ci_scripts/build_warehouses_before_snapshot_weightings.py` saved."""


class WarehouseFromBefore(StrEnum):
    """A warehouse `ci_scripts/build_warehouses_before_snapshot_weightings.py` wrote, by
    the name a scenario gives it."""

    JSON = "JSON"
    GIT_JSON = "git JSON"
    POSTGRESQL = "PostgreSQL"


_ARCHIVES = {
    WarehouseFromBefore.JSON: ("json.zip", WarehouseKind.NON_VERSIONED),
    WarehouseFromBefore.GIT_JSON: ("git.zip", WarehouseKind.GIT),
}


def write_warehouse_from_before(
    kind: WarehouseFromBefore, root: Path, postgresql_url: str | None = None
) -> dict[str, str]:
    """Writes the warehouse into `root`, or for PostgreSQL into the empty database at
    `postgresql_url`, and answers the storage section that opens it."""
    if kind is WarehouseFromBefore.POSTGRESQL:
        if postgresql_url is None:
            raise ValueError("a PostgreSQL warehouse is written into an empty database")
        _write_dump_into_database(postgresql_url)
        return {
            "root_path": str(root),
            "warehouse_kind": WarehouseKind.POSTGRESQL.value,
            "warehouse_url": postgresql_url,
        }
    archive, warehouse_kind = _ARCHIVES[kind]
    with zipfile.ZipFile(FIXTURES / archive) as zipped:
        zipped.extractall(root)
    return {"root_path": str(root), "warehouse_kind": warehouse_kind.value}


def _write_dump_into_database(url: str) -> None:
    psql = shutil.which("psql", path=str(POSTGRES_BIN_PATH))
    if psql is None:
        raise FileNotFoundError(f"no psql in {POSTGRES_BIN_PATH}")
    subprocess.run(
        [psql, "--quiet", "--set=ON_ERROR_STOP=1", f"--file={FIXTURES / 'postgresql.sql'}"]
        + [make_url(url).set(drivername="postgresql").render_as_string(False)],
        check=True,
        capture_output=True,
    )
