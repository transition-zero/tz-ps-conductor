"""Importing a contract must not load a database driver: the runner depends on this
package for Protocols alone."""

from __future__ import annotations

import subprocess
import sys
import textwrap

# sqlalchemy arrives with the `sqlite` extra and duckdb is a plain dependency, so neither
# is absent here: what this checks is that an adapter's import stays inside a function.
DRIVERS = ("sqlalchemy", "duckdb")

ADAPTERS = "tz_ps_datawarehouse.adapters"


def _drivers_loaded_after(source: str) -> list[str]:
    script = textwrap.dedent(source) + (
        f'\nprint(",".join(d for d in {DRIVERS!r} if d in sys.modules))\n'
    )
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    return [driver for driver in result.stdout.strip().split(",") if driver]


def test_importing_the_package_does_not_load_a_driver() -> None:
    assert (
        _drivers_loaded_after(
            """
            import sys
            import tz_ps_datawarehouse
            """
        )
        == []
    )


def test_importing_the_runner_does_not_load_a_driver() -> None:
    assert (
        _drivers_loaded_after(
            """
            import sys
            import tz_ps_runner
            """
        )
        == []
    )


def test_building_a_warehouse_does_not_load_a_driver() -> None:
    """The factory module is imported at package root, so its adapter imports have to
    stay inside the function bodies."""
    assert (
        _drivers_loaded_after(
            """
            import sys
            import tempfile

            from tz_ps_datawarehouse import (
                StorageConfig,
                WarehouseDependencies,
                WarehouseKind,
                build_warehouse,
            )
            from tz_ps_local_objectstore import LocalObjectStore

            with tempfile.TemporaryDirectory() as root:
                storage = StorageConfig(
                    root_path=root, warehouse_kind=WarehouseKind.NON_VERSIONED
                )
                build_warehouse(
                    WarehouseDependencies(
                        storage=storage,
                        object_store=LocalObjectStore(storage.object_store_path),
                    )
                )
            """
        )
        == []
    )


def test_importing_the_package_loads_no_adapter() -> None:
    script = (
        "import sys\nimport tz_ps_datawarehouse\n"
        f"print(','.join(sorted(name for name in sys.modules if name.startswith({ADAPTERS!r}))))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == ""
