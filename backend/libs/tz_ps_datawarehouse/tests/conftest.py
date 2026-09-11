from __future__ import annotations

from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    NetworkWarehouse,
    ProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore


@pytest.fixture(params=[SqliteRunStore])
def run_store(request: pytest.FixtureRequest, database_url: str) -> DurableRunStore:
    """A new backend joins the contract suite by joining `params`."""
    store: DurableRunStore = request.param(database_url)
    return store


class _Warehouses(NamedTuple):
    """Both halves of one backend, matched.

    Private, and exposed through the two fixtures below rather than imported: a
    test module cannot import this conftest, because `--import-mode=importlib`
    resolves every `tests/` directory to the bare module `tests`.
    """

    networks: NetworkWarehouse
    projects: ProjectWarehouse

    keeps_every_version: bool
    """False for a backend storing one version and no genealogy, which the contract
    exempts from the run-authored version guarantees."""


def _json_warehouses(root: Path) -> _Warehouses:
    networks = JsonNetworkWarehouse(root)
    return _Warehouses(networks, JsonProjectWarehouse(root, networks), keeps_every_version=False)


def _git_warehouses(root: Path) -> _Warehouses:
    networks = GitJSONNetworkWarehouse(root)
    return _Warehouses(networks, GitJSONProjectWarehouse(root, networks), keeps_every_version=True)


@pytest.fixture(params=[_json_warehouses, _git_warehouses], ids=["json", "git"])
def _both_warehouses(request: pytest.FixtureRequest, tmp_path: Path) -> _Warehouses:
    """A new backend joins the contract suite by joining `params`, as a callable
    taking the root it may write under."""
    built: _Warehouses = request.param(tmp_path)
    return built


@pytest.fixture()
def networks(_both_warehouses: _Warehouses) -> NetworkWarehouse:
    return _both_warehouses.networks


@pytest.fixture()
def projects(_both_warehouses: _Warehouses) -> ProjectWarehouse:
    """The project warehouse matching `networks`."""
    return _both_warehouses.projects


@pytest.fixture()
def keeps_every_version(_both_warehouses: _Warehouses) -> bool:
    return _both_warehouses.keeps_every_version
