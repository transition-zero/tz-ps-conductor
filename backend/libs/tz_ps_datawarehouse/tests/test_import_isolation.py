"""Importing a contract must not pull a database driver: the runner depends on this
package for Protocols alone, and drivers are opt-in extras."""

from __future__ import annotations

import subprocess
import sys
import textwrap

# sqlalchemy is the `sqlite` extra, duckdb the `parquet` one. Both are reachable from
# an adapter, so checking only the first would miss a warehouse that pulls the second.
DRIVERS = ("sqlalchemy", "duckdb")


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

            from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_warehouse

            with tempfile.TemporaryDirectory() as root:
                build_warehouse(
                    StorageConfig(root_path=root, warehouse_kind=WarehouseKind.NON_VERSIONED)
                )
            """
        )
        == []
    )
