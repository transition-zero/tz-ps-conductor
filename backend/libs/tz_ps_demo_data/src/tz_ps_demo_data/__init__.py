"""The demo project a server writes at its first start. It names the PyPSA framework, which
neither the conductor nor the HTTP adapter may import, so it is its own package and the
conductor reads it through the `tz_ps_conductor.demo_data` entry point."""

from __future__ import annotations

import logging

from tz_ps_models import Parameter
from tz_ps_pypsa import FRAMEWORK_NAME

from tz_ps_conductor import DemoProject, Network

logging.getLogger(__name__).addHandler(logging.NullHandler())

DEMO_PROJECT = "Demo"
DISPATCH_NETWORK = "dispatch"
SHORT_OF_SUPPLY_NETWORK = "short-of-supply"
_DEMO_DESCRIPTION = "A demo project to explore Conductor"

_HOURS = 24
_DAY = "2030-01-01"
_TIMESTEPS = tuple(f"{_DAY}T{hour:02d}:00" for hour in range(_HOURS))

GENERATION_BUS = "north"
_DEMAND_BUS = "south"
_WEST_BUS = "west"
_EAST_BUS = "east"
# Four points on Burke Island, off the Marie Byrd Land coast of Antarctica, each at least
# 2 km inside the coastline that OpenStreetMap draws, which is the map page's basemap.
# OpenStreetMap draws Burke Island with open sea on every side, so the map page shows a
# whole island. It draws the other islands of that coast joined to the ice sheet.
_POSITION_BY_BUS = {
    GENERATION_BUS: (-105.025, -72.973),
    _EAST_BUS: (-104.739, -73.108),
    _DEMAND_BUS: (-104.801, -73.193),
    _WEST_BUS: (-105.056, -73.061),
}

_LINE_ENDS = (
    (GENERATION_BUS, _EAST_BUS),
    (_EAST_BUS, _DEMAND_BUS),
    (_DEMAND_BUS, _WEST_BUS),
    (_WEST_BUS, GENERATION_BUS),
)
# The ring gives the generators two paths to the load, so no line carries more than half
# the load and no line binds.
_LINE_MW = 200.0
# With zero reactance the linearised solve leaves the ring's flow split undetermined.
_LINE_REACTANCE = 0.1

_DEMAND = "demand"
# One day of demand on a small island: a night trough of 55 MW, a morning rise, a flat
# afternoon and an evening peak of 100 MW at 19:00. The 24 values total 1,850 MWh.
# fmt: off
_LOAD_MW_BY_HOUR = (
    62.0, 58.0, 56.0, 55.0, 56.0, 60.0, 68.0, 78.0,
    84.0, 86.0, 85.0, 84.0, 82.0, 80.0, 79.0, 80.0,
    84.0, 91.0, 97.0, 100.0, 95.0, 86.0, 76.0, 68.0,
)
# fmt: on

_WIND_GENERATOR = "wind"
_WIND_MW = 100.0
_WIND_PRICE = 10.0
# The share of the wind farm's 100 MW that each hour can give. The wind blows hardest
# before dawn and drops through the afternoon.
# fmt: off
_WIND_AVAILABILITY_BY_HOUR = (
    0.62, 0.65, 0.68, 0.70, 0.71, 0.69, 0.64, 0.58,
    0.50, 0.43, 0.37, 0.32, 0.29, 0.28, 0.30, 0.35,
    0.42, 0.50, 0.57, 0.62, 0.66, 0.68, 0.67, 0.64,
)
# fmt: on

_DIESEL_GENERATOR = "diesel"
_DIESEL_MW = 100.0
_DIESEL_PRICE = 100.0

_GAS_GENERATOR = "gas"
_FIRST_GAS_MW = 30.0
_GAS_PRICE = 50.0

# The map page groups a bus's generators by carrier and colours each group by the
# carrier's `color`, so two generators with no carrier draw as one grey marker.
_COLOUR_BY_CARRIER = {
    _WIND_GENERATOR: "#3b86d6",
    _DIESEL_GENERATOR: "#4a4a4a",
    _GAS_GENERATOR: "#d35f28",
}


def build_demo_project() -> DemoProject:
    return DemoProject(
        name=DEMO_PROJECT,
        description=_DEMO_DESCRIPTION,
        networks=(build_dispatch_network(), build_short_of_supply_network()),
    )


def _build_island_network(name: str) -> Network:
    network = Network(name=name, framework=FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS
    _add_island_buses(network)
    _add_ring_lines(network)
    network.add_component("Load", _DEMAND, bus=_DEMAND_BUS, p_set=list(_LOAD_MW_BY_HOUR))
    return network


def _add_island_buses(network: Network) -> None:
    for bus, (longitude, latitude) in _POSITION_BY_BUS.items():
        network.add_component("Bus", bus, x=longitude, y=latitude)


def _add_ring_lines(network: Network) -> None:
    for first_bus, second_bus in _LINE_ENDS:
        network.add_component(
            "Line",
            f"{first_bus}-{second_bus}",
            bus0=first_bus,
            bus1=second_bus,
            s_nom=_LINE_MW,
            x=_LINE_REACTANCE,
        )


def build_dispatch_network() -> Network:
    """The demo case that solves at the first try. The wind takes every hour it can and the
    diesel covers the rest; the diesel alone meets the peak, so no hour can fall short. The
    objective is 74,390 EUR."""
    network = _build_island_network(DISPATCH_NETWORK)
    network.add_component(
        "Generator",
        _WIND_GENERATOR,
        bus=GENERATION_BUS,
        p_nom=_WIND_MW,
        marginal_cost=_WIND_PRICE,
        carrier=_WIND_GENERATOR,
    ).add_component(
        "Generator",
        _DIESEL_GENERATOR,
        bus=GENERATION_BUS,
        p_nom=_DIESEL_MW,
        marginal_cost=_DIESEL_PRICE,
        carrier=_DIESEL_GENERATOR,
    )
    _add_carriers(network, (_WIND_GENERATOR, _DIESEL_GENERATOR))
    _set_wind_availability(network)
    return network


def _add_carriers(network: Network, carriers: tuple[str, ...]) -> None:
    for carrier in carriers:
        network.add_component(
            "Carrier", carrier, color=_COLOUR_BY_CARRIER[carrier], nice_name=carrier.title()
        )


def _set_wind_availability(network: Network) -> None:
    wind = network.find_component("Generator", _WIND_GENERATOR)
    assert wind is not None
    network.set_parameter(wind, Parameter(attribute="p_max_pu", values=_WIND_AVAILABILITY_BY_HOUR))


def build_short_of_supply_network() -> Network:
    """30 MW of gas meets no hour of the day, so the solve is infeasible until a person
    raises it; at 110 MW the objective is 92,500 EUR. It is the network of
    `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`."""
    network = _build_island_network(SHORT_OF_SUPPLY_NETWORK)
    network.add_component(
        "Generator",
        _GAS_GENERATOR,
        bus=GENERATION_BUS,
        p_nom=_FIRST_GAS_MW,
        marginal_cost=_GAS_PRICE,
        carrier=_GAS_GENERATOR,
    )
    _add_carriers(network, (_GAS_GENERATOR,))
    return network
