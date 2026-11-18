from __future__ import annotations

from collections.abc import Callable, Iterator

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import Warehouse
from tz_ps_http.app import build_app
from tz_ps_http.routes import get_runner_dependency, get_warehouse_dependency
from tz_ps_runner import Runner

from tz_ps_conductor.dependencies import clear_dependencies, get_warehouse


@pytest.fixture
def warehouse() -> Warehouse:
    """The process warehouse, not one of its own: a run authors a version of the network
    it read, so the runner and the test have to be looking at the same one."""
    return get_warehouse()


@pytest.fixture
def make_client(warehouse: Warehouse) -> Callable[[Runner], TestClient]:
    def _make(runner: Runner) -> TestClient:
        # A fresh app per client: overriding the module-level singleton would leak
        # dependencies between tests and need a teardown to undo.
        app = build_app()
        app.dependency_overrides[get_runner_dependency] = lambda: runner
        app.dependency_overrides[get_warehouse_dependency] = lambda: warehouse
        return TestClient(app)

    return _make


@pytest.fixture(autouse=True)
def _release_the_ambient_runner() -> Iterator[None]:
    """DBOS is a process-wide singleton and the ambient runner always launches one, so
    a test that reaches for it would otherwise strand it and break the next suite."""
    yield
    clear_dependencies()
