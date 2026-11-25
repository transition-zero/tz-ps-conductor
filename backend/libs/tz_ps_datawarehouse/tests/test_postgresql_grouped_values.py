from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    CorruptRecordError,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _crossings, network_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.duckdb_limits import DUCKDB_TEMP_DIRECTORY
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    QueriedValue,
    QueriedValueKind,
    ValueQuery,
    ValueTimeQuery,
)

KEY = NetworkKey(project="acme", name="baseline")

LENGTH = 48


@pytest.fixture()
def warehouse(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
            root_path=str(tmp_path),
        )
    )
    yield built
    built.stop()


def _write_postgresql(url: str, statement: str) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(text(statement))
        finally:
            await engine.dispose()

    asyncio.run(run())


def _store(warehouse: Warehouse) -> None:
    """g1 and g2 each hold ``p_max_pu`` as the series 0, 1, 2 and on."""
    warehouse.projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(LENGTH)),
    )
    for name in ("g1", "g2"):
        component = ComponentModel(name=name, component_type="Generator")
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=tuple(float(index) for index in range(LENGTH))),
            capable=frozenset({"p_max_pu"}),
        )
        network.add_or_replace(component)
    warehouse.networks.add(network, "create network")


def test_a_window_stages_only_its_own_snapshots(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    answered_numbers: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The slice crosses through DuckDB's own connection, which ``answered_numbers`` cannot
    see, so the statement it sends is read back here."""
    # Arrange
    _store(warehouse)
    answered_numbers.clear()
    statements: list[str] = []
    build = _crossings._build_held_series_query

    def record(*arguments: Any) -> str:
        statements.append(build(*arguments))
        return statements[-1]

    monkeypatch.setattr(_crossings, "_build_held_series_query", record)
    query = ValueQuery(
        "Generator",
        QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
        ("time",),
        varies_over_time=True,
        time=ValueTimeQuery(offset=24, limit=2),
    )

    # Act
    grouped = warehouse.networks.read_grouped_values(KEY, query)

    # Assert
    staged = [
        row.length
        for statement in statements
        for row in read_postgresql(
            postgresql_url, f'SELECT array_length("values", 1) AS length FROM ({statement}) AS held'
        )
    ]
    assert staged == [2, 2]
    assert grouped.series[0].values == (48.0, 50.0)
    assert answered_numbers == []


def test_a_value_of_a_component_the_version_does_not_hold_is_a_corrupt_record(
    warehouse: Warehouse, postgresql_url: str
) -> None:
    # Arrange
    _store(warehouse)
    _write_postgresql(postgresql_url, "UPDATE component SET name = 'gone' WHERE name = 'g1'")
    query = ValueQuery(
        "Generator",
        QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
        ("component",),
        varies_over_time=True,
    )

    # Act / Assert
    with pytest.raises(CorruptRecordError):
        warehouse.networks.read_grouped_values(KEY, query)


def test_the_window_is_staged_under_the_configured_temp_directory(
    warehouse: Warehouse, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _store(warehouse)
    staged: list[Path] = []
    copy = _crossings.copy_series_window

    def record(attachment: Any, target: Path, *arguments: Any) -> None:
        staged.append(target)
        copy(attachment, target, *arguments)

    monkeypatch.setattr(network_warehouse, "copy_series_window", record)
    query = ValueQuery(
        "Generator",
        QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
        ("time",),
        varies_over_time=True,
    )

    # Act
    warehouse.networks.read_grouped_values(KEY, query)

    # Assert
    assert [target.is_relative_to(tmp_path / DUCKDB_TEMP_DIRECTORY) for target in staged] == [True]


@pytest.mark.parametrize(
    ("time", "expected"),
    [
        (ValueTimeQuery(offset=46, limit=2**31), [(92.0, 94.0)]),
        (ValueTimeQuery(offset=2**31), []),
    ],
)
def test_a_window_past_a_postgresql_array_index_answers_only_the_stored_snapshots(
    warehouse: Warehouse, time: ValueTimeQuery, expected: list[tuple[float, ...]]
) -> None:
    # Arrange
    _store(warehouse)
    query = ValueQuery(
        "Generator",
        QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
        ("time",),
        varies_over_time=True,
        time=time,
    )

    # Act
    grouped = warehouse.networks.read_grouped_values(KEY, query)

    # Assert
    assert [series.values for series in grouped.series] == expected
    assert grouped.time is not None
    assert grouped.time.offset == time.offset
