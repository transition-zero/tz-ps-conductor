"""Importing a contract must not pull a database driver: the runner depends on this
package for Protocols alone, and drivers are opt-in extras."""

from __future__ import annotations

import subprocess
import sys
import textwrap

import pytest
import tz_ps_datawarehouse
from tz_ps_datawarehouse import _ADAPTER_MODULES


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


@pytest.mark.parametrize("name", sorted(_ADAPTER_MODULES))
def test_a_lazily_resolved_name_resolves(name: str) -> None:
    # A module rename would otherwise break the map silently, at attribute access.
    assert getattr(tz_ps_datawarehouse, name).__name__ == name


@pytest.mark.parametrize("name", sorted(_ADAPTER_MODULES))
def test_a_lazily_resolved_name_is_exported(name: str) -> None:
    assert name in tz_ps_datawarehouse.__all__
