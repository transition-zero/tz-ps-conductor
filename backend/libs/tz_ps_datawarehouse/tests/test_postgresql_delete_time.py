"""The delete of a project's networks is measured against the save of the same series on the
same machine, so the bound holds on a fast machine and a slow one alike."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from pathlib import Path

import numpy as np
import pytest
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import ComponentModel, NetworkModel, Parameter, ProjectModel

pytestmark = pytest.mark.slow

_PROJECT = "acme"

_GENERATOR_COUNT = 1_142
"""10,003,920 values, about 80 MB of series."""

_HOURS = 8_760

_SMALL_NETWORK_COUNT = 19

_MEASURED_DELETE_SHARE_OF_THE_SAVE = 0.00334
"""The highest of three runs on Linux, which measured 0.00287 to 0.00334."""

_MEASURED_SHARE_OF_A_DELETE_OF_THE_ROWS = 0.035
"""The lowest of three runs of a delete that removed the rows in the request, which measured
0.035 to 0.043."""

_DELETE_SHARE_OF_THE_SAVE = 0.015
"""Wide, because a few milliseconds of noise move the share. Raise it only with a new
measurement in ``_MEASURED_DELETE_SHARE_OF_THE_SAVE``."""


@pytest.fixture()
def warehouse(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
        root_path=str(tmp_path),
    )
    built = build_warehouse(storage)
    try:
        built.projects.create(ProjectModel(name=_PROJECT))
        yield built
    finally:
        built.stop()


def _build_network(name: str, generator_count: int) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name="pypsa",
        timesteps=tuple(f"t{hour}" for hour in range(_HOURS)),
    )
    values = np.random.default_rng(seed=1).random((generator_count, _HOURS))
    for index in range(generator_count):
        component = ComponentModel(component_type="Generator", name=f"gen_{index}")
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=values[index]), check_capability=False
        )
    return network


def _measure_seconds(work: Callable[[], object]) -> float:
    started = time.perf_counter()
    work()
    return time.perf_counter() - started


def test_a_project_delete_takes_a_small_share_of_the_time_its_series_took_to_save(
    warehouse: Warehouse,
) -> None:
    # Arrange
    for index in range(_SMALL_NETWORK_COUNT):
        warehouse.networks.add(_build_network(f"small_{index}", 2), "create network")
    large = _build_network("large", _GENERATOR_COUNT)
    save_seconds = _measure_seconds(lambda: warehouse.networks.add(large, "create network"))

    # Act
    delete_seconds = _measure_seconds(lambda: warehouse.projects.delete(_PROJECT, cascade=True))

    # Assert
    share = delete_seconds / save_seconds
    assert share <= _DELETE_SHARE_OF_THE_SAVE, (
        f"{delete_seconds:.4f} s against {save_seconds:.3f} s"
    )


def test_a_delete_that_removed_the_rows_in_the_request_would_fail() -> None:
    assert _MEASURED_DELETE_SHARE_OF_THE_SAVE < _DELETE_SHARE_OF_THE_SAVE
    assert _DELETE_SHARE_OF_THE_SAVE < _MEASURED_SHARE_OF_A_DELETE_OF_THE_ROWS
