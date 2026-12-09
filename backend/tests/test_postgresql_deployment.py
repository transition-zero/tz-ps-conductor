from __future__ import annotations

import json
from pathlib import Path

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.postgresql.scheduled_jobs import DELETED_NETWORKS_JOB

from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_runner,
    start_root_lock,
)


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
        "warehouse_settings": {"url": postgresql_url},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()

    # Act
    get_runner()
    clear_dependencies()

    # Assert
    assert sorted(root.rglob("*.sqlite*")) == []


@pytest.fixture()
def postgresql_config(postgresql_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    storage = {
        "root_path": str(tmp_path / "root"),
        "warehouse_kind": "POSTGRESQL",
        "warehouse_settings": {"url": postgresql_url},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()


@pytest.mark.usefixtures("postgresql_config")
def test_the_process_that_owns_the_storage_root_schedules_the_removal_of_deleted_networks() -> None:
    """Not the only schedule: the conductor's own jobs are saved beside it, and
    ``tests/test_dependencies.py`` holds which ones."""
    # Act
    start_root_lock()
    try:
        get_runner()
        schedules = DBOS.list_schedules()
    finally:
        clear_dependencies()

    # Assert
    assert DELETED_NETWORKS_JOB in [schedule["schedule_name"] for schedule in schedules]


@pytest.mark.usefixtures("postgresql_config")
def test_a_process_that_does_not_own_the_storage_root_schedules_nothing() -> None:
    """A notebook's run of a job would stop with the notebook."""
    # Act
    try:
        get_runner()
        schedules = DBOS.list_schedules()
    finally:
        clear_dependencies()

    # Assert
    assert schedules == []
