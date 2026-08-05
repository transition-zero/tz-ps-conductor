from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import JsonNetworkWarehouse, JsonProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_http.app import create_app
from tz_ps_http.routes import runner_dependency, warehouse_dependency
from tz_ps_runner import Runner

from tz_ps_composer import ComposerWarehouse


@pytest.fixture
def job_store(tmp_path: Path) -> SqliteJobStore:
    return SqliteJobStore(f"sqlite:///{tmp_path / 'jobs.sqlite'}")


@pytest.fixture
def warehouse(tmp_path: Path) -> ComposerWarehouse:
    networks = JsonNetworkWarehouse(tmp_path)
    return ComposerWarehouse(networks=networks, projects=JsonProjectWarehouse(tmp_path, networks))


@pytest.fixture
def make_client(warehouse: ComposerWarehouse) -> Callable[[Runner], TestClient]:
    def _make(runner: Runner) -> TestClient:
        # A fresh app per client: overriding the module-level singleton would leak
        # dependencies between tests and need a teardown to undo.
        app = create_app()
        app.dependency_overrides[runner_dependency] = lambda: runner
        app.dependency_overrides[warehouse_dependency] = lambda: warehouse
        return TestClient(app)

    return _make
