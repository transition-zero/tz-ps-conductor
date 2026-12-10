"""A storage root whose folder is named ``name=value`` makes DuckDB read the folder as a
partition of the file under it, and a column of that name then holds the value."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ComponentKey, ComponentModel, NetworkKey, NetworkModel, ProjectModel

from tz_ps_conductor import Project, SeriesStagingSpace
from tz_ps_conductor.dependencies import get_object_store, get_warehouse
from tz_ps_conductor.series_csv_file import SeriesCsvFile
from tz_ps_conductor.series_parquet_file import SeriesParquetFile
from tz_ps_conductor.series_patch import SeriesSource

_PROJECT = "acme"

_NETWORK = "baseline"

_TIMESTEPS = ("t0", "t1", "t2")

_STAGING_LIMIT_BYTES = 256 * 1024 * 1024


def _build_csv(path: Path) -> SeriesSource:
    path.write_text("timestep,gas\nt0,1\nt1,2\nt2,3\n", encoding="utf-8")
    return SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset({"gas"}))


def _build_parquet(path: Path) -> SeriesSource:
    connection = duckdb.connect()
    try:
        connection.execute(
            "COPY (SELECT * FROM (VALUES ('t0', 1.0), ('t1', 2.0), ('t2', 3.0)) "
            f"AS rows(timestep, gas)) TO '{path.as_posix()}' (FORMAT parquet)"
        )
    finally:
        connection.close()
    return SeriesParquetFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset({"gas"}))


@pytest.mark.parametrize(
    ("build_source", "partition"),
    [(_build_csv, "c1=7"), (_build_parquet, "gas=7")],
    ids=["csv", "parquet"],
)
def test_a_scratch_folder_named_like_a_partition_adds_no_column(
    tmp_path: Path, build_source: Callable[[Path], SeriesSource], partition: str
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    network = NetworkModel(
        project_name=_PROJECT,
        name=_NETWORK,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=_TIMESTEPS,
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    # Splatted: ComponentModel carries its attributes as extras.
    attributes: dict[str, Any] = {"component_type": "Generator", "name": "gas", "bus": "zone_1"}
    network.add_or_replace(ComponentModel(**attributes))
    warehouse.networks.add(network, "create network")
    staging_space = SeriesStagingSpace(
        get_object_store(), DuckdbLimits(_STAGING_LIMIT_BYTES, tmp_path / partition / "duckdb-temp")
    )
    project = Project.build_factory(warehouse, staging_space).get(_PROJECT)
    source = build_source(tmp_path / "p_max_pu.file")

    # Act
    project.write_series(_NETWORK, [source], title="from a file")

    # Assert
    held = warehouse.networks.get_version(NetworkKey(project=_PROJECT, name=_NETWORK))
    component = held.network.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    assert parameter is not None
    assert list(parameter.values) == [1.0, 2.0, 3.0]
