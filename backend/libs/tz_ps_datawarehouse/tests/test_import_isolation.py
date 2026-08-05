"""Importing a contract must not pull a database driver: the runner depends on this
package for Protocols alone, and drivers are opt-in extras.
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


def test_importing_the_runner_does_not_load_a_driver() -> None:
    assert not _driver_loaded_after(
        """
        import sys
        import tz_ps_runner
        """
    )
