"""A save that inserts many rows into a version table analyzes that table before it returns,
so the next read plans with statistics that know the new network."""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, event
from sqlalchemy.pool import Pool
from tz_ps_datawarehouse import (
    PostgresqlLimits,
    SeriesChange,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _statistics
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import (
    DEFAULT_KEYFRAME_INTERVAL,
    PostgresqlSettings,
)
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    SeriesIdentity,
)
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")
GENERATORS = ("gas", "wind")
VERSION_TABLES = (
    "component",
    "component_removal",
    "value",
    "value_removal",
    "keyframe_component",
    "keyframe_value",
)
KEYFRAME_INTERVAL = 4
"""One save that changes the ``p_nom`` of both generators: it removes two value rows and
adds two."""
SCALAR_VALUE_COUNT = 6
"""The values of ``_network``, which ``add`` writes as rows of their own."""
SERIES_VALUES = (0.1, 0.2, 0.3)

Reader = Callable[..., list[Any]]


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    yield from _open_warehouse(postgresql_url, DEFAULT_KEYFRAME_INTERVAL)


@pytest.fixture()
def keyframed_warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    yield from _open_warehouse(postgresql_url, KEYFRAME_INTERVAL)


@pytest.fixture()
def refused_connect_after_commit(warehouse: Warehouse) -> Iterator[None]:
    commits: list[Any] = []

    def record_commit(connection: Any) -> None:
        commits.append(connection)

    def raise_after_commit(*_: Any) -> None:
        if commits:
            raise ConnectionRefusedError("the server refused the connection")

    event.listen(Engine, "commit", record_commit)
    event.listen(Pool, "checkout", raise_after_commit)
    try:
        yield
    finally:
        event.remove(Pool, "checkout", raise_after_commit)
        event.remove(Engine, "commit", record_commit)


def _open_warehouse(url: str, keyframe_interval: int) -> Iterator[Warehouse]:
    # One connection, so a save within about a second of the last one runs on the server
    # process that has not reported the earlier save's inserted rows yet.
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(
                    url=url,
                    keyframe_interval=keyframe_interval,
                    limits=PostgresqlLimits(pool_size=1, max_overflow=0),
                ),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        yield built
    finally:
        built.stop()


def _network(p_nom: float = 100.0) -> NetworkModel:
    """Two components and six values."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=("t0", "t1", "t2"),
    )
    for name in GENERATORS:
        body = {"name": name, "component_type": "Generator", "p_nom": p_nom, "carrier": name}
        network.add_or_replace(ComponentModel.model_validate({**body, "marginal_cost": 10.0}))
    return network


def _build_network_with_series() -> NetworkModel:
    network = _network()
    for component in network.components:
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=SERIES_VALUES), check_capability=False
        )
    return network


def _build_series_change() -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    series = {SeriesIdentity("Generator", name, "p_max_pu"): SERIES_VALUES for name in GENERATORS}
    write_series_parquet(parquet, series)
    return SeriesChange(parquet)


def _read_analyze_counts(read: Reader, url: str) -> dict[str, int]:
    """``analyze_count`` counts a manual ANALYZE only; autovacuum counts in
    ``autoanalyze_count``."""
    rows = read(
        url,
        "SELECT relname, analyze_count FROM pg_stat_user_tables WHERE relname = ANY(:tables)",
        {"tables": list(VERSION_TABLES)},
    )
    return {relname: count for relname, count in rows}


def _build_counts(*analyzed: str) -> dict[str, int]:
    return {table: int(table in analyzed) for table in VERSION_TABLES}


def test_a_save_of_many_rows_analyzes_the_tables_it_filled(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Reader,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", 3)

    # Act
    warehouse.networks.add(_network(), "create network")

    # Assert
    assert _read_analyze_counts(read_postgresql, postgresql_url) == _build_counts(
        "value", "keyframe_value"
    )


def test_a_save_counts_the_series_rows_it_copies(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Reader,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", SCALAR_VALUE_COUNT + 1)

    # Act
    warehouse.networks.add(_build_network_with_series(), "create network")

    # Assert
    assert _read_analyze_counts(read_postgresql, postgresql_url) == _build_counts(
        "value", "keyframe_value"
    )


def test_the_rows_counted_at_the_start_of_a_save_do_not_count_toward_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", 5)

    # Act
    tables = _statistics.list_tables_to_analyze(
        {"value": 6, "keyframe_value": 1}, {"value": 8, "keyframe_value": 6, "component": 5}
    )

    # Assert
    assert [table.name for table in tables] == ["component", "keyframe_value"]


def test_a_save_of_few_rows_leaves_the_statistics_alone(
    warehouse: Warehouse, postgresql_url: str, read_postgresql: Reader
) -> None:
    # Act
    warehouse.networks.add(_network(), "create network")

    # Assert
    assert _read_analyze_counts(read_postgresql, postgresql_url) == _build_counts()


def test_a_keyframe_analyzes_its_tables(
    keyframed_warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Reader,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    keyframed_warehouse.networks.add(_network(), "create network")
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", 5)

    # Act
    keyframed_warehouse.networks.update(KEY, _network(p_nom=200.0), "edit")

    # Assert
    assert _read_analyze_counts(read_postgresql, postgresql_url) == _build_counts("keyframe_value")


def test_a_series_save_analyzes_the_rows_it_moved_from_staging(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Reader,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", len(GENERATORS))

    # Act
    warehouse.networks.write_series(KEY, _build_series_change(), "write series")

    # Assert
    assert _read_analyze_counts(read_postgresql, postgresql_url) == _build_counts("value")


def test_a_failed_analyze_leaves_the_save_reported(
    warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", 3)
    monkeypatch.setattr(_statistics, "_ANALYZE", "ANALYZE (NO_SUCH_OPTION) {tables}")

    # Act
    with caplog.at_level(logging.WARNING, logger=_statistics.logger.name):
        version = warehouse.networks.add(_network(), "create network")

    # Assert
    assert version.version_id == "1"
    assert any(
        record.name == _statistics.logger.name and record.levelno == logging.WARNING
        for record in caplog.records
    )


@pytest.mark.usefixtures("refused_connect_after_commit")
def test_a_refused_connect_after_the_commit_leaves_the_save_reported(
    warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    monkeypatch.setattr(_statistics, "ANALYZED_ROW_COUNT", 3)

    # Act
    with caplog.at_level(logging.WARNING, logger=_statistics.logger.name):
        version = warehouse.networks.add(_network(), "create network")

    # Assert
    assert version.version_id == "1"
    assert any(
        record.name == _statistics.logger.name and "refused" in record.getMessage()
        for record in caplog.records
    )
