from __future__ import annotations

from tz_ps_models import (
    DimensionLabel,
    DimensionRole,
    DimensionType,
    NetworkDimension,
    NetworkModel,
    Parameter,
)
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import ValueKind
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_pypsa.models import Bus, Generator

_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.4, 0.6)},
)


def test_a_pypsa_network_can_hold_stochastic_scenarios() -> None:
    assert PyPSAFramework().dimension_types == (
        DimensionType(name="scenario", role=DimensionRole.STOCHASTIC_SCENARIO),
    )


def test_a_member_of_a_generators_cost_takes_the_costs_parameter_type() -> None:
    generator = Framework.get(FRAMEWORK_NAME).get_component_type("Generator")

    found = generator.find_parameter_type("marginal_cost[scenario=high]")

    assert found is generator.find_parameter_type("marginal_cost")


def test_a_member_of_a_links_port_attribute_takes_the_port_familys_parameter_type() -> None:
    link = Framework.get(FRAMEWORK_NAME).get_component_type("Link")

    found = link.find_parameter_type("efficiency2[scenario=high]")

    assert found is link.find_parameter_type("efficiency")


def test_a_generated_component_holds_a_constant_and_a_series_member_through_a_dump() -> None:
    # Arrange
    gas = Generator(name="gas", bus="b", marginal_cost=50.0)
    gas.set_parameter(
        Parameter(
            attribute="marginal_cost[scenario=high]",
            value_kind=ValueKind.CONSTANT,
            values=(100.0,),
        ),
        check_capability=False,
    )
    gas.set_parameter(
        Parameter(attribute="p_max_pu[scenario=low]", values=(0.1, 0.2)), check_capability=False
    )
    network = NetworkModel(name="n", framework_name=FRAMEWORK_NAME, timesteps=("t0", "t1"))
    network.set_components([Bus(name="b"), gas])
    network.set_dimensions([_SCENARIOS])

    # Act
    loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

    # Assert
    loaded.validate_values()
    held = loaded.find_component(gas.component_key)
    assert held is not None
    assert held.find_value("marginal_cost") == 50.0
    assert held.find_value("marginal_cost[scenario=high]") == 100.0
    series = held.find_parameter("p_max_pu[scenario=low]")
    assert series is not None
    assert series.values.tolist() == [0.1, 0.2]
    assert loaded == network
