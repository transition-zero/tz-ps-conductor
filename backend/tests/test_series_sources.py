from __future__ import annotations

import json
import math
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import SeriesChangeRefusedError
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    SeriesIdentity,
    VersionId,
)

from tz_ps_conductor import InlineSeriesPatch, MalformedSeriesChangeError, Project
from tz_ps_conductor.dependencies import get_warehouse

_PROJECT = "acme"

_NETWORK = "baseline"

_KEY = NetworkKey(project=_PROJECT, name=_NETWORK)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=_NETWORK,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=("t0", "t1", "t2"),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for name in ("gas", "wind"):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {"component_type": "Generator", "name": name, "bus": "zone_1"}
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _read_current_version_id() -> VersionId:
    return get_warehouse().networks.get_record(_KEY).version.version_id


def _find_held(name: str) -> list[float] | None:
    held = get_warehouse().networks.get_version(_KEY)
    component = held.network.find_component(ComponentKey(name=name, component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    return None if parameter is None else list(parameter.values)


@pytest.fixture
def project() -> Project:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    return Project.get(_PROJECT)


def test_every_source_is_written_as_one_version(project: Project) -> None:
    # Arrange
    before = _read_current_version_id()
    as_mapping = InlineSeriesPatch({"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}})
    body = {"generators": {"p_max_pu": {"wind": [0.4, "NaN", 0.6]}}}
    as_chunks = InlineSeriesPatch([json.dumps(body).encode("utf-8")])

    # Act
    summary = project.write_series(_NETWORK, [as_mapping, as_chunks], title="update")

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [0.1, 0.2, 0.3]
    wind = _find_held("wind")
    assert wind is not None
    assert math.isnan(wind[1])
    assert [wind[0], wind[2]] == [0.4, 0.6]


def test_two_sources_that_name_one_series_are_refused_and_nothing_is_written(
    project: Project,
) -> None:
    # Arrange
    before = _read_current_version_id()
    first = InlineSeriesPatch({"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}})
    second = InlineSeriesPatch(
        {"generators": {"p_max_pu": {"gas": [0.4, 0.5, 0.6], "wind": [1.0, 1.0, 1.0]}}}
    )

    # Act
    with pytest.raises(SeriesChangeRefusedError) as refused:
        project.write_series(_NETWORK, [first, second], title="update")

    # Assert
    [refusal] = refused.value.refused
    assert refusal.identity == SeriesIdentity("Generator", "gas", "p_max_pu")
    assert refusal.reason == "the change names this series 2 times"
    assert _read_current_version_id() == before
    assert _find_held("wind") is None


def test_a_removal_in_one_source_and_a_write_in_another_are_both_applied(
    project: Project,
) -> None:
    # Arrange
    project.write_series(
        _NETWORK, {"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}}, title="set gas"
    )
    removal = InlineSeriesPatch({"generators": {"p_max_pu": {"gas": None}}})
    write = InlineSeriesPatch({"generators": {"p_max_pu": {"wind": [0.7, 0.8, 0.9]}}})

    # Act
    project.write_series(_NETWORK, [removal, write], title="swap")

    # Assert
    assert _find_held("gas") is None
    assert _find_held("wind") == [0.7, 0.8, 0.9]


def test_sources_that_name_no_series_are_malformed(project: Project) -> None:
    # Arrange
    empty = InlineSeriesPatch({"generators": {}})

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [empty, empty], title="update")

    # Assert
    assert str(malformed.value).endswith("it names no series to write or remove")
