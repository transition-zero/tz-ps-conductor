"""Frameworks reach the composer by entry point, never by name.

A network names its framework as a string and the model resolves it from a
registry. Nothing above the framework layer may import a framework package -
import-linter forbids it - so something has to put them in that registry, and
importing them by name is exactly what the contracts exist to prevent.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

_BACKEND = Path(__file__).parents[1]


def _in_a_fresh_process(code: str) -> str:
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, cwd=_BACKEND
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def test_every_installed_framework_is_registered_by_the_composition_root() -> None:
    # Without this a default resolves through a fallback that declares nothing,
    # and a network reads as holding no values at all.
    registered = _in_a_fresh_process(
        "from tz_ps_composer.dependencies import discover_frameworks; "
        "discover_frameworks(); "
        "from tz_ps_models.framework import Framework; "
        "print(sorted(Framework.get_names()))"
    )
    assert "OSeMOSYS" in registered
    assert "PyPSA" in registered


def test_the_composer_still_names_no_framework_package() -> None:
    # The discovery is by entry point precisely so this stays true.
    found = subprocess.run(
        ["git", "grep", "-l", "-E", "tz_ps_pypsa|tz_ps_osemosys", "--", "src"],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
    ).stdout.split()
    assert found == [], f"named by: {found}"
