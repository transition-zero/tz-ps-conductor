"""Diffing a network against the version just saved must report no change.

`diff` compares components with `!=`, and pydantic compares private attributes,
so a component carrying the scalar a parameter displaced differs from the copy
read back out of storage even though the two hold the same data.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_models import ComponentModel, NetworkModel, ProjectModel
from tz_ps_models.parameter import Parameter

PROJECT = "acme"
CAPABLE = frozenset({"CapitalCost"})


@pytest.fixture()
def network_warehouse(tmp_path: Path) -> JsonNetworkWarehouse:
    return JsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, network_warehouse: JsonNetworkWarehouse
) -> JsonProjectWarehouse:
    warehouse = JsonProjectWarehouse(tmp_path, network_warehouse)
    warehouse.create(ProjectModel(name=PROJECT))
    return warehouse


def _network_with_an_edited_component() -> NetworkModel:
    network = NetworkModel(
        project_name=PROJECT,
        name="baseline",
        framework_name="osemosys",
        timesteps=("2020", "2021"),
    )
    component = ComponentModel.model_validate(
        {"name": "CSP", "component_type": "technology", "CapitalCost": 0.5}
    )
    component.set_parameter(Parameter(attribute="CapitalCost", values=(1.0, 2.0)), capable=CAPABLE)
    network.add_or_replace(component)
    return network


def test_diffing_a_network_against_the_version_just_saved_reports_no_change(
    network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
) -> None:
    network = _network_with_an_edited_component()
    network_warehouse.add(network, "v1")

    difference = network_warehouse.build_diff(network)

    assert difference.changed_components == ()
    assert difference.added_components == ()
    assert difference.removed_components == ()
