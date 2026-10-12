from __future__ import annotations

import json
from pathlib import Path

import pytest

from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_runner


def test_a_postgresql_warehouse_writes_no_sqlite_file(
    postgresql_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    root = tmp_path / "root"
    # The state folder exists, so a SQLite database would be created there rather than fail.
    (root / "state").mkdir(parents=True)
    storage = {
        "root_path": str(root),
        "warehouse_kind": "POSTGRESQL",
        "warehouse_url": postgresql_url,
    }
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()

    # Act
    get_runner()
    clear_dependencies()

    # Assert
    assert sorted(root.rglob("*.sqlite*")) == []
