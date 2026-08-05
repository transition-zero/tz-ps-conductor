from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def isolated_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Point `~` at a scratch directory for every test.

    Config defaults resolve through expanduser, so a test that builds the real
    dependencies without a `storage` section would otherwise read and write the
    developer's real ~/tz_ps_composer.
    """
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    return home
