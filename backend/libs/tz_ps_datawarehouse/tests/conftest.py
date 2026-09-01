from __future__ import annotations

from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    InMemoryResultWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    ProjectWarehouse,
    ResultWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import DuckDbResultWarehouse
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
    """The project warehouse matching `networks`, which is what creates a
    network's first version."""
    return _both_warehouses.projects


@pytest.fixture()
def keeps_every_version(_both_warehouses: _Warehouses) -> bool:
    """Whether this backend keeps version genealogy, which is what decides the
    run-authored version guarantees the contract holds it to."""
    return _both_warehouses.keeps_every_version


def _in_memory(root: Path) -> ResultWarehouse:
    """The root is ignored; nothing is written."""
    return InMemoryResultWarehouse()


@pytest.fixture(params=[_in_memory, DuckDbResultWarehouse])
def result_warehouse(request: pytest.FixtureRequest, tmp_path: Path) -> ResultWarehouse:
    """A new backend joins the contract suite by joining `params`, as a callable taking
    the root it may write under."""
    built: ResultWarehouse = request.param(tmp_path / "results")
    return built
