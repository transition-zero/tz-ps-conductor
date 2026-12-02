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
_PEAK_HOUR = 18
_BASE_LOAD_MW = 60.0
_PEAK_LOAD_MW = 100.0
_FIRST_GAS_MW = 30.0
_GAS_PRICE = 50.0

GENERATION_BUS = "north"
DEMAND_BUS = "south"
_WEST_BUS = "west"
_EAST_BUS = "east"
# Four points on Burke Island, off the Marie Byrd Land coast of Antarctica, each at least
# 2 km inside the coastline that OpenStreetMap draws, which is the map page's basemap.
# OpenStreetMap draws Burke Island with open sea on every side, so the map page shows a
# whole island. It draws the other islands of that coast joined to the ice sheet.
_POSITION_BY_BUS = {
    GENERATION_BUS: (-105.025, -72.973),
    _EAST_BUS: (-104.739, -73.108),
    DEMAND_BUS: (-104.801, -73.193),
    _WEST_BUS: (-105.056, -73.061),
}

_LINE_ENDS = (
    (GENERATION_BUS, _EAST_BUS),
    (_EAST_BUS, DEMAND_BUS),
    (DEMAND_BUS, _WEST_BUS),
    (_WEST_BUS, GENERATION_BUS),
)
# The ring gives the generators two paths to the load, so no line carries more than half
# the load and no line binds.
_LINE_MW = 200.0
# A linearised solve gives an AC line no flow while its reactance is zero.
_LINE_REACTANCE = 0.1


def build_demo_project() -> DemoProject:
    return DemoProject(
        name=DEMO_PROJECT,
        description=_DEMO_DESCRIPTION,
        networks=(build_dispatch_network(), build_short_of_supply_network()),
    )


def _build_island_network(name: str) -> Network:
    network = Network(name=name, framework=FRAMEWORK_NAME)
    _add_island_buses(network)
    _add_ring_lines(network)
    return network


def _add_island_buses(network: Network) -> None:
    """A bus takes `x` as its longitude."""
    for bus, (longitude, latitude) in _POSITION_BY_BUS.items():
        network.add_component("Bus", bus, x=longitude, y=latitude)


def _add_ring_lines(network: Network) -> None:
    """A line takes `x` as its reactance."""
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
    """The demo case that solves at the first try."""
    network = _build_island_network(DISPATCH_NETWORK)
    network.timesteps = ("t0", "t1", "t2")
    network.add_component("Load", "demand", bus=DEMAND_BUS, p_set=95.0).add_component(
        "Generator", "cheap", bus=GENERATION_BUS, p_nom=100.0, marginal_cost=10.0
    ).add_component("Generator", "backup", bus=GENERATION_BUS, p_nom=100.0, marginal_cost=100.0)
    cheap = network.find_component("Generator", "cheap")
    assert cheap is not None
    network.set_parameter(cheap, Parameter(attribute="p_max_pu", values=(0.9, 0.5, 0.2)))
    return network


def build_short_of_supply_network() -> Network:
    """30 MW of gas meets no hour, so the solve is infeasible until a person raises it; at
    110 MW the objective is 74,000 EUR. It is the network of
    `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`."""
    network = _build_island_network(SHORT_OF_SUPPLY_NETWORK)
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    load_mw = [_PEAK_LOAD_MW if hour == _PEAK_HOUR else _BASE_LOAD_MW for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus=DEMAND_BUS, p_set=load_mw).add_component(
        "Generator", "gas", bus=GENERATION_BUS, p_nom=_FIRST_GAS_MW, marginal_cost=_GAS_PRICE
    )
    return network
