"""A series change is staged within a DuckDB memory limit far below what its body holds.

Only the staging is held to the small limit; the warehouse keeps the test's default.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ComponentKey, ComponentModel, NetworkKey, NetworkModel, ProjectModel

from tz_ps_conductor import Project, SeriesStagingSpace
from tz_ps_conductor.dependencies import get_evaluation_lock, get_object_store, get_warehouse

pytestmark = pytest.mark.slow

TIMESTEP_COUNT = 8_760

SERIES_COUNT = 240
"""2,102,400 values: a 42 MB body."""

STAGING_LIMIT_BYTES = 128 * 1024 * 1024
"""Staging the whole body at once needed about 230 bytes of DuckDB memory for each value,
about 480 MB here."""

_EIGHTEEN_CHARACTER_VALUE = 1 / 3

_CHUNK_BYTES = 64 * 1024

_PROJECT = "acme"

_NETWORK = "year"

_BUS = "zone_1"


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=_NETWORK,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for index in range(SERIES_COUNT):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": f"gen_{index}",
            "bus": _BUS,
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _write_body_file(path: Path) -> Path:
    values = [_EIGHTEEN_CHARACTER_VALUE] * TIMESTEP_COUNT
    series = {f"gen_{index}": values for index in range(SERIES_COUNT)}
    path.write_text(json.dumps({"generators": {"p_max_pu": series}}), encoding="utf-8")
    return path


def _iterate_chunks(path: Path) -> Iterator[bytes]:
    with path.open("rb") as stream:
        while chunk := stream.read(_CHUNK_BYTES):
            yield chunk


@pytest.fixture
def bounded_project(tmp_path: Path) -> Project:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    staging_space = SeriesStagingSpace(
        get_object_store(), DuckdbLimits(STAGING_LIMIT_BYTES, tmp_path / "duckdb-temp")
    )
    return Project.build_factory(warehouse, staging_space, get_evaluation_lock()).get(_PROJECT)


def test_a_body_holding_many_times_the_staging_limit_is_written(
    tmp_path: Path, bounded_project: Project
) -> None:
    # Arrange
    body = _write_body_file(tmp_path / "body.json")

    # Act
    written = bounded_project.write_series(_NETWORK, _iterate_chunks(body), title="update")

    # Assert
    assert len(written.changed) == SERIES_COUNT
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name=_NETWORK))
    key = ComponentKey(name=f"gen_{SERIES_COUNT - 1}", component_type="Generator")
    last = held.network.find_component(key)
    assert last is not None
    parameter = last.find_parameter("p_max_pu")
    assert parameter is not None
    assert list(parameter.values) == [_EIGHTEEN_CHARACTER_VALUE] * TIMESTEP_COUNT
