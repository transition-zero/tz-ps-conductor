from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    DurableRunStore,
    InMemoryResultWarehouse,
    ResultWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import DuckDbResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore


@pytest.fixture(params=[SqliteRunStore])
def run_store(request: pytest.FixtureRequest, database_url: str) -> DurableRunStore:
    """A new backend joins the contract suite by joining `params`."""
    store: DurableRunStore = request.param(database_url)
    return store


def _in_memory(root: Path) -> ResultWarehouse:
    """The root is ignored; nothing is written."""
    return InMemoryResultWarehouse()


@pytest.fixture(params=[_in_memory, DuckDbResultWarehouse])
def result_warehouse(request: pytest.FixtureRequest, tmp_path: Path) -> ResultWarehouse:
    """A new backend joins the contract suite by joining `params`, as a callable taking
    the root it may write under."""
    built: ResultWarehouse = request.param(tmp_path / "results")
    return built
