"""An import the release before the series file part recorded, at revision 0009, and staged
but never ran, runs once this release starts on the same storage root."""

from __future__ import annotations

import json
import shutil
import time
from collections import Counter
from contextlib import ExitStack
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_models import ImportStatus

from tests.steps.api_client import build_client
from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_import_store

_FIXTURE = Path(__file__).parent / "fixtures" / "example_3.nc"
_IMPORT_ID = "a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5"
_STAGED_FILE = "f0e1d2c3b4a5f6e7d8c9b0a1f2e3d4c5.nc"
_TIMEOUT_SECONDS = 60.0


def _record_at_0009(storage: StorageConfig) -> None:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", storage.jobs_url)
    Path(storage.root_path, "state").mkdir(parents=True, exist_ok=True)
    command.upgrade(configuration, "0009")
    with create_engine(storage.jobs_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO imports (import_id, project, network_name, framework, file_name, "
                "staged_file, status, created_at) VALUES (:import_id, 'acme', 'baseline', "
                "'pypsa', 'example_3.nc', :staged_file, 'queued', '2026-10-20T00:00:00+00:00')"
            ),
            {"import_id": _IMPORT_ID, "staged_file": _STAGED_FILE},
        )
    staging = Path(storage.root_path) / "imports"
    staging.mkdir(parents=True, exist_ok=True)
    shutil.copy(_FIXTURE, staging / _STAGED_FILE)


def test_an_import_the_previous_release_recorded_still_runs_after_the_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path / "root"))
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": storage.root_path}}))
    clear_dependencies()
    Project.create("acme")
    _record_at_0009(storage)

    # Act
    with ExitStack() as stack:
        build_client(stack)
        deadline = time.monotonic() + _TIMEOUT_SECONDS
        while (imported := get_import_store().get(_IMPORT_ID)).outcome is None:
            assert time.monotonic() < deadline, "the recovered import never ended"
            time.sleep(0.05)

    # Assert
    assert imported.status is ImportStatus.SUCCEEDED, imported.outcome
    held = Project.get("acme").get_network("baseline")
    expected = Network.load_network_file("pypsa", _FIXTURE)
    count = Counter[str]
    assert count(c.component_type for c in held.components) == count(
        c.component_type for c in expected.components
    )
