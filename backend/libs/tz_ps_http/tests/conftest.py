from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import JsonNetworkWarehouse, JsonProjectWarehouse
from tz_ps_http.app import app
from tz_ps_http.routes import runner_dependency, warehouse_dependency
from tz_ps_runner import Runner

from tz_ps_composer import ComposerWarehouse

MakeClient = Callable[[Runner], TestClient]


@pytest.fixture
def warehouse(tmp_path: Path) -> ComposerWarehouse:
    networks = JsonNetworkWarehouse(tmp_path)
    return ComposerWarehouse(networks=networks, projects=JsonProjectWarehouse(tmp_path, networks))


@pytest.fixture
def make_client(warehouse: ComposerWarehouse) -> Iterator[MakeClient]:
    clients: list[TestClient] = []

    def _make(runner: Runner) -> TestClient:
        app.dependency_overrides[runner_dependency] = lambda: runner
        app.dependency_overrides[warehouse_dependency] = lambda: warehouse
        client = TestClient(app)
        clients.append(client)
        return client

    yield _make

    for client in clients:
        client.close()
    app.dependency_overrides.clear()
