"""A keyframe's foreign key checks plan against the version tables as they are at the save, not
as they were when the connection first ran a check."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from sqlalchemy import text
from tz_ps_datawarehouse import PostgresqlLimits, Warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    LoopBoundEngine,
    start_migrated_engine,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import DEFAULT_KEYFRAME_INTERVAL
from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
    build_postgresql_warehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ComponentModel, NetworkModel, ProjectModel
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

PROJECT = "acme"
SMALL_GENERATOR_COUNT = 10
LARGE_GENERATOR_COUNT = 1_000
VALUES_OF_EACH_GENERATOR = 3
LARGE_VALUE_COUNT = LARGE_GENERATOR_COUNT * VALUES_OF_EACH_GENERATOR
WHOLE_NETWORK_INDEX = "ix_value_network_id_component_type_component_name_attribute"
"""The index a check planned on a small ``value`` can take, with ``network_id`` as its only
condition, so that each check reads every value row of the network."""

Reader = Callable[..., list[Any]]

_READ_WHOLE_NETWORK_INDEX_READS = (
    "SELECT idx_tup_read FROM pg_stat_user_indexes WHERE indexrelname = :index"
)


class _OneConnectionWarehouse(NamedTuple):
    warehouse: Warehouse
    started: LoopBoundEngine

    def report_counts(self) -> None:
        """The server reports a process's counts at most once a second, so the process the
        saves ran on reports them now."""

        async def report() -> None:
            async with self.started.engine.connect() as connection:
                autocommit = await connection.execution_options(isolation_level="AUTOCOMMIT")
                await autocommit.execute(text("SELECT pg_stat_force_next_flush()"))

        self.started.loop_thread.run_until_complete(report())


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def one_connection_warehouse(
    postgresql_url: str, tmp_path: Path
) -> Iterator[_OneConnectionWarehouse]:
    # One connection, so the large save runs on the process that planned the small one's checks.
    started = start_migrated_engine(postgresql_url, PostgresqlLimits(pool_size=1, max_overflow=0))
    try:
        warehouse = build_postgresql_warehouse(
            started,
            DuckdbLimits.build_default(tmp_path),
            DEFAULT_KEYFRAME_INTERVAL,
            object_store=InMemoryObjectStore(),
        )
        warehouse.projects.create(ProjectModel(name=PROJECT))
        yield _OneConnectionWarehouse(warehouse, started)
    finally:
        started.stop()


def _build_network(name: str, generator_count: int) -> NetworkModel:
    network = NetworkModel(project_name=PROJECT, name=name, framework_name="pypsa")
    for index in range(generator_count):
        body = {"name": f"gen_{index}", "component_type": "Generator", "carrier": "gas"}
        network.add_or_replace(
            ComponentModel.model_validate({**body, "p_nom": 100.0, "marginal_cost": 10.0})
        )
    return network


def test_a_large_save_after_a_small_one_checks_its_keyframe_rows_without_reading_the_whole_network(
    one_connection_warehouse: _OneConnectionWarehouse,
    postgresql_url: str,
    read_postgresql: Reader,
) -> None:
    # Arrange
    networks = one_connection_warehouse.warehouse.networks
    networks.add(_build_network("small", SMALL_GENERATOR_COUNT), "small")

    # Act
    networks.add(_build_network("large", LARGE_GENERATOR_COUNT), "large")

    # Assert
    one_connection_warehouse.report_counts()
    ((index_reads,),) = read_postgresql(
        postgresql_url, _READ_WHOLE_NETWORK_INDEX_READS, {"index": WHOLE_NETWORK_INDEX}
    )
    assert index_reads < LARGE_VALUE_COUNT
