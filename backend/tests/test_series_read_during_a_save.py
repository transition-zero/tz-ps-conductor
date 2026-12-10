"""A narrowed series read that names no version answers the version that is current when
its copy runs, so a save that lands in between does not take the read's version away."""

from __future__ import annotations

import json
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_models import ComponentModel, NetworkModel, ProjectModel

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse

_PROJECT = "acme"

_NETWORK = "baseline"

_TIMESTEPS = ("t0", "t1", "t2")


def _build_network() -> NetworkModel:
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
    return network


def _write_series(project: Project, values: list[float], title: str) -> None:
    project.write_series(_NETWORK, {"generators": {"p_max_pu": {"gas": values}}}, title=title)


@pytest.fixture
def unversioned_project(monkeypatch: pytest.MonkeyPatch) -> Project:
    """The backend that keeps one version, where a save takes the version before it away."""
    storage = {"warehouse_kind": WarehouseKind.NON_VERSIONED.value}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    project = Project.get(_PROJECT)
    _write_series(project, [0.5, 0.25, 0.125], "set the series")
    return project


def test_a_narrowed_read_answers_a_save_that_lands_before_its_copy(
    unversioned_project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks = get_warehouse().networks
    get_record = networks.get_record
    saves: list[None] = []

    def save_after_the_record_read(*arguments: Any, **options: Any) -> Any:
        record = get_record(*arguments, **options)
        if not saves:
            saves.append(None)
            _write_series(unversioned_project, [1.0, 2.0, 4.0], "save before the copy")
        return record

    monkeypatch.setattr(networks, "get_record", save_after_the_record_read)

    # Act
    read = unversioned_project.read_series(_NETWORK, offset=0, limit=2)
    body = json.loads(b"".join(read.iterate_json()))

    # Assert
    assert saves == [None]
    assert body["timesteps"] == ["t0", "t1"]
    assert body["series"]["generators"]["p_max_pu"]["gas"] == [1.0, 2.0]
