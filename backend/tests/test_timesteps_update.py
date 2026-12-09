from __future__ import annotations

import json
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import VersionConflictError, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    SeriesIdentity,
    VersionId,
)

from tz_ps_conductor import Network, Project, TimestepsHaveSeriesError
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse

_TIMESTEP_COUNTS = (3, 600)
"""600 is past the 512 values a stored version keeps in its document, so those series sit
in parquet, and 3 keeps them in the document."""


def _build_network(count: int) -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for name in ("gas", "wind"):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {"component_type": "Generator", "name": name, "bus": "zone_1"}
        network.add_or_replace(ComponentModel(**attributes))
    return network


@pytest.fixture(params=_TIMESTEP_COUNTS)
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED], ids=lambda kind: kind.value
)
def project(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch, count: int) -> Project:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": request.param.value}}))
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(count), "create network")
    body = {
        "generators": {
            "p_max_pu": {"gas": [0.5] * count, "wind": [0.25] * count},
            "p_min_pu": {"gas": [0.1] * count},
        }
    }
    Project.get("acme").write_series(
        "baseline", [json.dumps(body).encode("utf-8")], title="update series"
    )
    return Project.get("acme")


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("refusing a new axis must load no series")


def test_a_refused_axis_names_every_series_in_the_way_and_loads_none(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    before = project.get_network_record("baseline")
    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)
    monkeypatch.setattr(Network, "parse_model", _refuse)

    # Act
    with pytest.raises(TimestepsHaveSeriesError) as refused:
        project.update_timesteps("baseline", ("a", "b"), title="replace timesteps")

    # Assert
    assert sorted(refused.value.series) == [
        SeriesIdentity("Generator", "gas", "p_max_pu"),
        SeriesIdentity("Generator", "gas", "p_min_pu"),
        SeriesIdentity("Generator", "wind", "p_max_pu"),
    ]
    assert project.get_network_record("baseline") == before


def test_a_stale_expected_version_is_refused_before_the_series_in_the_way(
    project: Project,
) -> None:
    # Arrange
    before = project.get_network_record("baseline")

    # Act
    with pytest.raises(VersionConflictError) as refused:
        project.update_timesteps(
            "baseline",
            ("a", "b"),
            title="replace timesteps",
            expected_version_id=VersionId("stale"),
        )

    # Assert
    assert refused.value.expected == "stale"
    assert refused.value.found == before.version.version_id
    assert project.get_network_record("baseline") == before


def test_a_stale_expected_version_is_refused_before_the_slice_is_refused(
    project: Project,
) -> None:
    # Arrange
    before = project.get_network_record("baseline")

    # Act
    with pytest.raises(VersionConflictError) as refused:
        project.slice_timesteps(
            "baseline",
            ("t0", "absent"),
            title="slice timesteps",
            expected_version_id=VersionId("stale"),
        )

    # Assert
    assert refused.value.expected == "stale"
    assert refused.value.found == before.version.version_id
    assert project.get_network_record("baseline") == before


def test_a_series_written_after_the_check_stops_an_unguarded_replace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(3), "create network")
    project = Project.get("acme")
    load = project.get_network

    def _load_then_write_a_series(name: str, **kwargs: Any) -> Network:
        loaded = load(name, **kwargs)
        body = {"generators": {"p_max_pu": {"gas": [0.5, 0.5, 0.5]}}}
        project.write_series(name, [json.dumps(body).encode("utf-8")], title="update series")
        return loaded

    monkeypatch.setattr(project, "get_network", _load_then_write_a_series)

    # Act
    with pytest.raises(VersionConflictError):
        project.update_timesteps("baseline", ["a", "b", "c"], title="replace timesteps")

    # Assert
    record = warehouse.networks.get_record(NetworkKey(project="acme", name="baseline"))
    assert record.timesteps == ("t0", "t1", "t2")


def test_weightings_sent_with_the_axis_held_land_while_a_series_is_held(
    project: Project, count: int
) -> None:
    # Arrange
    held = tuple(f"t{index}" for index in range(count))

    # Act
    project.update_timesteps(
        "baseline",
        held,
        title="replace timesteps",
        snapshot_weightings={"objective": [3.0] * count},
    )

    # Assert
    network = project.get_network_without_series_values("baseline")
    assert list(network.snapshot_weightings["objective"]) == [3.0] * count
    assert tuple(network.timesteps) == held
    assert project.get_series_index("baseline").series


def test_weightings_sent_with_the_axis_held_and_a_stale_expected_version_are_refused(
    project: Project, count: int
) -> None:
    # Arrange
    before = project.get_network_record("baseline")

    # Act
    with pytest.raises(VersionConflictError) as refused:
        project.update_timesteps(
            "baseline",
            tuple(f"t{index}" for index in range(count)),
            title="replace timesteps",
            snapshot_weightings={"objective": [3.0] * count},
            expected_version_id=VersionId("stale"),
        )

    # Assert
    assert refused.value.found == before.version.version_id
    assert project.get_network_record("baseline") == before
