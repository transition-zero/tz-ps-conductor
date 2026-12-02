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
_CRUZEN_ISLAND_LONGITUDE = -140.335
_CRUZEN_ISLAND_LATITUDE = -74.748


def build_demo_project() -> DemoProject:
    return DemoProject(
        name=DEMO_PROJECT,
        description=_DEMO_DESCRIPTION,
        networks=(build_dispatch_network(), build_short_of_supply_network()),
    )


def build_dispatch_network() -> Network:
    """The demo case that solves at the first try."""
    network = Network(name=DISPATCH_NETWORK, framework=FRAMEWORK_NAME)
    network.timesteps = ("t0", "t1", "t2")
    network.add_component(
        "Bus", "bus", x=_CRUZEN_ISLAND_LONGITUDE, y=_CRUZEN_ISLAND_LATITUDE
    ).add_component("Load", "demand", bus="bus", p_set=95.0).add_component(
        "Generator", "cheap", bus="bus", p_nom=100.0, marginal_cost=10.0
    ).add_component("Generator", "backup", bus="bus", p_nom=100.0, marginal_cost=100.0)
    cheap = network.find_component("Generator", "cheap")
    assert cheap is not None
    network.set_parameter(cheap, Parameter(attribute="p_max_pu", values=(0.9, 0.5, 0.2)))
    return network


def build_short_of_supply_network() -> Network:
    """30 MW of gas meets no hour, so the solve is infeasible until a person raises it; at
    110 MW the objective is 74,000 EUR. It is the network of
    `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`."""
    network = Network(name=SHORT_OF_SUPPLY_NETWORK, framework=FRAMEWORK_NAME)
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    load_mw = [_PEAK_LOAD_MW if hour == _PEAK_HOUR else _BASE_LOAD_MW for hour in range(_HOURS)]
    network.add_component(
        "Bus", "bus", x=_CRUZEN_ISLAND_LONGITUDE, y=_CRUZEN_ISLAND_LATITUDE
    ).add_component("Load", "demand", bus="bus", p_set=load_mw).add_component(
        "Generator", "gas", bus="bus", p_nom=_FIRST_GAS_MW, marginal_cost=_GAS_PRICE
    )
    return network
