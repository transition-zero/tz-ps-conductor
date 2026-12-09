"""The delete of a project's networks is measured against the save of the same series on the
same machine, so the bound holds on a fast machine and a slow one alike. Each is the fastest of
three, because a delete takes a few milliseconds and one stall of the machine can outlast it."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path

import numpy as np
import pytest
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import ComponentModel, NetworkModel, Parameter, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

pytestmark = pytest.mark.slow

_PROJECTS = ("acme", "globex", "initech")

_GENERATOR_COUNT = 1_142
"""10,003,920 values, about 80 MB of series."""

_HOURS = 8_760

_SMALL_NETWORK_COUNT = 19

_MEASURED_DELETE_SHARE_OF_THE_SAVE = 0.00334
"""The highest of three runs on Linux, which measured 0.00287 to 0.00334, each from one save
and one delete rather than the fastest of three."""

_MEASURED_SHARE_OF_A_DELETE_OF_THE_ROWS = 0.035
"""The lowest of three runs of a delete that removed the rows in the request, which measured
0.035 to 0.043, each from one save and one delete rather than the fastest of three."""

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
    built = build_warehouse(build_warehouse_dependencies(storage))
    try:
        yield built
    finally:
        built.stop()


def _build_network(project: str, name: str, generator_count: int) -> NetworkModel:
    network = NetworkModel(
        project_name=project,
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
    save_seconds = min(
        _create_project_and_time_large_save(warehouse, project) for project in _PROJECTS
    )

    # Act
    delete_seconds = min(
        _measure_seconds(partial(warehouse.projects.delete, project, cascade=True))
        for project in _PROJECTS
    )

    # Assert
    share = delete_seconds / save_seconds
    assert share <= _DELETE_SHARE_OF_THE_SAVE, (
        f"{delete_seconds:.4f} s against {save_seconds:.3f} s"
    )


def _create_project_and_time_large_save(warehouse: Warehouse, project: str) -> float:
    warehouse.projects.create(ProjectModel(name=project))
    for index in range(_SMALL_NETWORK_COUNT):
        warehouse.networks.add(_build_network(project, f"small_{index}", 2), "create network")
    large = _build_network(project, "large", _GENERATOR_COUNT)
    return _measure_seconds(lambda: warehouse.networks.add(large, "create network"))


def test_a_delete_that_removed_the_rows_in_the_request_would_fail() -> None:
    assert _MEASURED_DELETE_SHARE_OF_THE_SAVE < _DELETE_SHARE_OF_THE_SAVE
    assert _DELETE_SHARE_OF_THE_SAVE < _MEASURED_SHARE_OF_A_DELETE_OF_THE_ROWS
