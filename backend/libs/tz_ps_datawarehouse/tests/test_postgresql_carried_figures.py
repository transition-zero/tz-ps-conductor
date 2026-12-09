"""A PostgreSQL write whose metadata already answers every figure reads none of the rows of
the version it wrote (#3196)."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ComponentsChange,
    NetworkWarehouse,
    ProjectWarehouse,
    PutComponent,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _saves
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import build_child_lineage
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    Aggregate,
    ComponentModel,
    Figure,
    NetworkKey,
    NetworkModel,
    ProjectModel,
)

# Registers the framework the components and the expression below need.
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")

BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)
"""A grouped figure over one component type, which a change of another type cannot move."""


@pytest.fixture(autouse=True)
def declared(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(PyPSAFramework, "figures", property(lambda _: (BY_CARRIER,)))


def _build_component(**held: Any) -> ComponentModel:
    """A PyPSA component holds its bus, its carrier and its capacity as extra fields. The
    model declares none of them, so a type checker refuses each as an argument and the body
    goes in as a mapping."""
    body: dict[str, Any] = dict(held)
    return ComponentModel(**body)


def _build_network() -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.add_or_replace(_build_component(name="wind", component_type="Carrier"))
    network.add_or_replace(_build_component(name="b0", component_type="Bus"))
    network.add_or_replace(
        _build_component(
            name="gas", component_type="Generator", bus="b0", carrier="wind", p_nom=4.0
        )
    )
    return network


@pytest.fixture()
def networks(postgresql_url: str, tmp_path: Path) -> Iterator[NetworkWarehouse]:
    built: Warehouse = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=postgresql_url),
                root_path=str(tmp_path / "postgresql"),
            )
        )
    )
    try:
        projects: ProjectWarehouse = built.projects
        projects.create(ProjectModel(name=KEY.project))
        built.networks.add(_build_network(), "create network")
        yield built.networks
    finally:
        built.stop()


@pytest.fixture()
def rows_read(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Each version whose rows the figure step read. The step builds the lineage of the
    version it wrote before it reads any row, and nothing else in that module builds one.
    """
    read: list[int] = []
    original = build_child_lineage

    def record(parent: Any, child: Any) -> Any:
        read.append(int(child.version_number))
        return original(parent, child)

    monkeypatch.setattr(_saves, "build_child_lineage", record)
    return read


def _read_figure(networks: NetworkWarehouse) -> dict[str, Any]:
    held = networks.get_record(KEY).metadata[f"figure:{BY_CARRIER.name}"]
    answer: dict[str, Any] = json.loads(str(held))
    return answer


def _build_change(component: ComponentModel) -> ComponentsChange:
    return ComponentsChange(put_components=(PutComponent(component),))


def test_a_change_that_carries_every_figure_reads_no_row(
    networks: NetworkWarehouse, rows_read: list[int]
) -> None:
    # Arrange
    bus = _build_component(name="b1", component_type="Bus", v_nom=132.0)

    # Act
    networks.update(KEY, _build_change(bus), "another bus")

    # Assert
    assert rows_read == []
    assert _read_figure(networks)["value"] == 4.0


def test_a_change_the_figure_reads_reads_the_rows(
    networks: NetworkWarehouse, rows_read: list[int]
) -> None:
    """The pair of the test above: a change of the type the figure reads works it out
    again, so the same probe records the read."""
    # Arrange
    generator = _build_component(
        name="gas", component_type="Generator", bus="b0", carrier="wind", p_nom=9.0
    )

    # Act
    networks.update(KEY, _build_change(generator), "raise the capacity")

    # Assert
    assert rows_read != []
    assert _read_figure(networks)["value"] == 9.0
