from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql import _crossings
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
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


def test_a_window_stages_only_its_own_snapshots(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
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
