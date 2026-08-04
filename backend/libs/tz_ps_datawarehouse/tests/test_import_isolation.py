"""Importing a contract must not pull a database driver: the runner depends on this
package for Protocols alone, and drivers are opt-in extras.

tz_ps_durable_runner is deliberately not covered here: it declares sqlalchemy
directly for DBOS, so importing it loads the driver by design.
"""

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


def test_importing_a_contract_module_does_not_load_a_driver() -> None:
    assert not _driver_loaded_after(
        """
        import sys
        import tz_ps_datawarehouse.job_store
        import tz_ps_datawarehouse.warehouse
        """
    )


def test_touching_the_adapter_loads_its_driver() -> None:
    assert _driver_loaded_after(
        """
        import sys
        import tz_ps_datawarehouse
        tz_ps_datawarehouse.SqliteJobStore
        """
    )


def test_importing_the_runner_does_not_load_a_driver() -> None:
    assert not _driver_loaded_after(
        """
        import sys
        import tz_ps_runner
        """
    )
