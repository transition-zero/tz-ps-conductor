"""Rebuild the committed warehouses that hold a network saved before snapshot weightings.

One warehouse of each kind: JSON, git JSON and PostgreSQL. Each holds project
"before-weightings" with network "baseline": 4 hourly snapshots, load "demand" holding a
series, and two saves. The JSON warehouse keeps only the second.

The fixtures stand for what a release before snapshot weightings stored, so run this only
on a commit whose network has no snapshot weightings:

    uv run python ci_scripts/build_warehouses_before_snapshot_weightings.py

The git and JSON warehouses are zipped, because git cannot commit a folder that holds a
`.git`. The PostgreSQL warehouse is a plain `pg_dump` of the database, which the embedded
server's `psql` restores.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from collections.abc import Iterator
from pathlib import Path

from embedded_postgres._commands import POSTGRES_BIN_PATH
from sqlalchemy.engine import make_url
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.postgresql import build_server_url, create_test_database, run_embedded_server

from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

OUTPUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "before_snapshot_weightings"
PROJECT = "before-weightings"
NETWORK = "baseline"
SNAPSHOTS = ["2030-01-01 00:00", "2030-01-01 01:00", "2030-01-01 02:00", "2030-01-01 03:00"]
DEMAND = [10.0, 20.0, 30.0, 40.0]
# What a running warehouse leaves beside its records, which a restore does not need.
_LEFT_OUT = ("state", ".git/hooks")
_LOCK_SUFFIX = ".lock"


def main() -> int:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        for kind, archive in ((WarehouseKind.NON_VERSIONED, "json"), (WarehouseKind.GIT, "git")):
            root = Path(scratch) / archive
            _save_two_versions({"root_path": str(root), "warehouse_kind": kind.value})
            _write_archive(root, OUTPUT / f"{archive}.zip")
        _write_postgresql_dump(Path(scratch) / "postgresql", OUTPUT / "postgresql.sql")
    for path in sorted(OUTPUT.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


def _save_two_versions(storage: dict[str, str]) -> None:
    os.environ[ENV_VAR] = json.dumps({"storage": storage, "logging": {"file": None}})
    clear_dependencies()
    try:
        project = Project.create(PROJECT)
        network = Network(name=NETWORK, framework="pypsa")
        network.timesteps = SNAPSHOTS
        network.add_component("Bus", "north")
        network.add_component("Load", "demand", bus="north", p_set=DEMAND)
        project.save_network(network, title="first")
        network = project.get_network(NETWORK)
        network.add_component("Generator", "gas", bus="north", p_nom=100.0, marginal_cost=50.0)
        project.save_network(network, title="second")
    finally:
        clear_dependencies()
        del os.environ[ENV_VAR]


def _write_archive(root: Path, archive: Path) -> None:
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for path in _iterate_kept_files(root):
            zipped.write(path, path.relative_to(root).as_posix())


def _iterate_kept_files(root: Path) -> Iterator[Path]:
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root).as_posix()
        if path.is_dir() or path.name.endswith(_LOCK_SUFFIX):
            continue
        if any(relative == part or relative.startswith(f"{part}/") for part in _LEFT_OUT):
            continue
        yield path


def _write_postgresql_dump(root: Path, dump: Path) -> None:
    with run_embedded_server() as server:
        databases = create_test_database(build_server_url(server))
        url = next(databases)
        try:
            _save_two_versions(
                {
                    "root_path": str(root),
                    "warehouse_kind": WarehouseKind.POSTGRESQL.value,
                    "warehouse_url": url,
                }
            )
            subprocess.run(
                [
                    _get_postgresql_program("pg_dump"),
                    "--no-owner",
                    "--no-privileges",
                    f"--file={dump}",
                    make_url(url).set(drivername="postgresql").render_as_string(False),
                ],
                check=True,
            )
        finally:
            next(databases, None)
    # pg_dump ends with a blank line, which the end-of-file hook would strip.
    dump.write_text(dump.read_text(encoding="utf-8").rstrip("\n") + "\n", encoding="utf-8")


def _get_postgresql_program(name: str) -> str:
    found = shutil.which(name, path=str(POSTGRES_BIN_PATH))
    if found is None:
        raise FileNotFoundError(f"no {name} in {POSTGRES_BIN_PATH}")
    return found


if __name__ == "__main__":
    sys.exit(main())
