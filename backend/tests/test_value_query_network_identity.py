from __future__ import annotations

from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import VersionNotFoundError, WarehouseKind
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel, ValueQuery

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse

_KEY = NetworkKey(project="acme", name="baseline")


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_KEY.project,
        name=_KEY.name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=("t0", "t1"),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    # Splatted: ComponentModel carries its attributes as extras.
    generator: dict[str, Any] = {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 10.0,
    }
    network.add_or_replace(ComponentModel(**generator))
    return network


def test_a_network_created_again_between_the_plan_and_the_read_answers_no_version(
    warehouse_kind: WarehouseKind,
) -> None:
    """A PostgreSQL warehouse gives a network created again under its name the version ids
    of the network before it, so the read finds the old id on the new network."""
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_KEY.project))
    warehouse.networks.add(_build_network(), "create network")
    project = Project.get(_KEY.project)
    planned = project.read_value_plan(_KEY.name, ValueQuery(expression="sum(Generator.p_nom)"))
    warehouse.networks.delete(_KEY)
    warehouse.networks.add(_build_network(), "create network again")

    # Act / Assert
    with pytest.raises(VersionNotFoundError):
        project.read_planned_values(planned)
