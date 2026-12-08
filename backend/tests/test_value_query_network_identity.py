from __future__ import annotations

import numpy as np
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import VersionNotFoundError, WarehouseKind
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, ValueQuery
from tz_ps_pypsa.models import Bus, Generator

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse

_KEY = NetworkKey(project="acme", name="baseline")


def _build_network(p_max_pu: tuple[float, float] = (0.5, 1.0)) -> NetworkModel:
    network = NetworkModel(
        project_name=_KEY.project,
        name=_KEY.name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=("t0", "t1"),
    )
    network.add_or_replace(Bus(name="zone_1"))
    generator = Generator(name="gas", bus="zone_1", p_nom=10.0)
    generator.p_max_pu = np.array(p_max_pu)
    network.add_or_replace(generator)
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


def test_a_network_created_again_with_a_zero_divisor_answers_no_version(
    warehouse_kind: WarehouseKind,
) -> None:
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_KEY.project))
    warehouse.networks.add(_build_network(), "create network")
    project = Project.get(_KEY.project)
    query = ValueQuery(expression="sum(1 / Generator.p_max_pu)")
    planned = project.read_value_plan(_KEY.name, query)
    warehouse.networks.delete(_KEY)
    warehouse.networks.add(_build_network(p_max_pu=(0.5, 0.0)), "create network again")

    # Act / Assert
    with pytest.raises(VersionNotFoundError):
        project.read_planned_values(planned)
