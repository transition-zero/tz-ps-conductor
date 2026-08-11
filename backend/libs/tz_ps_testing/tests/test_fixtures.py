"""The plugin is registered by entry point, so nothing imports it: if the entry point
breaks, every suite silently falls back to the developer's real home directory."""

from __future__ import annotations

import os
from pathlib import Path


def test_expanduser_resolves_into_the_scratch_home(isolated_home: Path) -> None:
    assert Path("~").expanduser() == isolated_home


def test_the_windows_home_variable_is_redirected_too(isolated_home: Path) -> None:
    assert Path(os.environ["USERPROFILE"]) == isolated_home
