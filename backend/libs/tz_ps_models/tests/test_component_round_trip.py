"""A component edited in memory must equal the same component reloaded.

A series shares a slot with the component field, so attaching one records the
scalar it displaced in `_static_behind_series`. That record is not serialized, so
without `ComponentModel.__eq__` excluding it, an edited component and its reloaded
copy would hold the same data and still compare unequal.
"""

from __future__ import annotations

from tz_ps_models.component import ComponentModel
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter

CAPABLE = frozenset({"CapitalCost"})


def _edited_component() -> ComponentModel:
    """A technology whose scalar CapitalCost was replaced by a series."""
    component = ComponentModel.model_validate(
        {"name": "CSP", "component_type": "technology", "CapitalCost": 0.5}
    )
    component.set_parameter(Parameter(attribute="CapitalCost", values=(1.0, 2.0)), capable=CAPABLE)
    return component


def _network_holding(component: ComponentModel) -> NetworkModel:
    network = NetworkModel(name="baseline", framework_name="osemosys", timesteps=("2020", "2021"))
    network.add_or_replace(component)
    return network


def test_an_edited_component_equals_its_reloaded_copy() -> None:
    live = _network_holding(_edited_component())
    reloaded = NetworkModel.model_validate(live.model_dump())

    assert live.components[0].model_dump(mode="json") == reloaded.components[0].model_dump(
        mode="json"
    )
    assert live.components[0].parameters == reloaded.components[0].parameters
    assert live.components[0] == reloaded.components[0]


def test_an_edited_network_equals_its_reloaded_copy() -> None:
    live = _network_holding(_edited_component())
    reloaded = NetworkModel.model_validate(live.model_dump())

    assert live.model_dump(mode="json") == reloaded.model_dump(mode="json")
    assert live == reloaded
