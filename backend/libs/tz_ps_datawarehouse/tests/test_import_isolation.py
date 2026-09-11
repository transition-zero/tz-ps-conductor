"""Importing a contract must not pull a database driver: the runner depends on this
package for Protocols alone, and drivers are opt-in extras."""

from __future__ import annotations

import subprocess
import sys
import textwrap


def _driver_loaded_after(source: str) -> bool:
    script = textwrap.dedent(source) + '\nprint("sqlalchemy" in sys.modules)\n'
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip() == "True"


def test_importing_the_package_does_not_load_a_driver() -> None:
    assert not _driver_loaded_after(
        """
        import sys
        import tz_ps_datawarehouse
        """
    )


def test_importing_the_runner_does_not_load_a_driver() -> None:
    assert not _driver_loaded_after(
        """
        import sys
        import tz_ps_runner
        """
    )


def test_building_a_warehouse_does_not_load_a_driver() -> None:
    """The factory module is imported at package root, so its adapter imports have to
    stay inside the function bodies."""
    assert not _driver_loaded_after(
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
