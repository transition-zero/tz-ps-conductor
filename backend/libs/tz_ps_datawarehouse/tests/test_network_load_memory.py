"""A load restores each long series as a float64 array, never a Python object per number.

Measured as ``test_series_read_memory.py`` measures the series grid's read: ``tracemalloc``
counts what Python's allocator holds, NumPy's arrays included, and not what DuckDB holds.
The loaded network itself holds eight bytes a number, so the bound is per added number.
"""

from __future__ import annotations

import tracemalloc
from collections.abc import Iterator
from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, StorageConfig, WarehouseKind, build_warehouse
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, Parameter, ProjectModel

TIMESTEP_COUNT = 8_760

FEW_GENERATORS = 2

MANY_GENERATORS = 60

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it.

The load measured about 26 bytes a number, nearly all of it DuckDB's fetch into NumPy while
it builds the array. Handing each series on as a list of floats measured about 40, and the
row-wise read this replaced about 180. Raise it only with a new measurement beside it."""

_PROJECT = "acme"


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture(params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def networks(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[NetworkWarehouse]:
    warehouse = build_warehouse(
        StorageConfig(root_path=str(tmp_path), warehouse_kind=request.param)
    )
    try:
        warehouse.projects.create(ProjectModel(name=_PROJECT))
        for name, generators in (("small", FEW_GENERATORS), ("large", MANY_GENERATORS)):
            warehouse.networks.add(_build_network(name, generators), "create network")
        yield warehouse.networks
    finally:
        warehouse.stop()


def _build_network(name: str, generators: int) -> NetworkModel:
    network = NetworkModel(project_name=_PROJECT, name=name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(TIMESTEP_COUNT))
    values = tuple(index / 7 for index in range(TIMESTEP_COUNT))
    for index in range(generators):
        generator = ComponentModel(name=f"gen_{index}", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=values), check_capability=False
        )
    return network


def _measure_the_load(networks: NetworkWarehouse, name: str) -> int:
    """The lower of two peaks, so a cost the process pays once counts in at most one."""
    return min(_measure_one_load(networks, name) for _ in range(2))


def _measure_one_load(networks: NetworkWarehouse, name: str) -> int:
    tracemalloc.start()
    try:
        networks.get_version(NetworkKey(project=_PROJECT, name=name))
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


def test_a_load_costs_less_than_one_python_float_per_added_number(
    networks: NetworkWarehouse,
) -> None:
    # Act
    small = _measure_the_load(networks, "small")
    large = _measure_the_load(networks, "large")

    # Assert
    added = (MANY_GENERATORS - FEW_GENERATORS) * TIMESTEP_COUNT
    assert large - small < added * _BYTES_PER_PYTHON_FLOAT, (
        f"{FEW_GENERATORS} series peaked at {small} bytes and {MANY_GENERATORS} at {large}: "
        f"{(large - small) / added:.1f} bytes per added number"
    )


def test_the_load_really_carries_every_series(networks: NetworkWarehouse) -> None:
    """Guards the test above, which a load that dropped the series would also satisfy."""
    loaded = networks.get_version(NetworkKey(project=_PROJECT, name="large")).network

    held = [parameter for component in loaded.components for parameter in component.parameters]
    assert len(held) == MANY_GENERATORS
    assert all(len(parameter.values) == TIMESTEP_COUNT for parameter in held)
