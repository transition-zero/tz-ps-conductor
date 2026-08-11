from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore


@pytest.fixture(autouse=True)
def isolated_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Config defaults resolve through expanduser, so a test that builds the real
    dependencies without a `storage` section would otherwise read and write the
    developer's real ~/tz_ps_composer.
    """
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    return home


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture
def job_store(database_url: str) -> SqliteJobStore:
    # Imported here rather than at module level: this plugin loads into every member's
    # suite, including those that do not install the sqlite extra.
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore

    return SqliteJobStore(database_url)
