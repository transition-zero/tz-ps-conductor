"""The two-zone grid that the 24/7 CFE study runs on, as a Composer network.

The buyer's node carries one generator for each clean technology of the study's palette
p1, and a battery, because ``cfe.add_buyer`` copies the node's own cost and profile into
the buyer's PPA.
"""

from __future__ import annotations

import numpy as np
from tz_ps_models.float_array import FloatArray

from tz_ps_composer import Network

CFE_HOURS = 48
CFE_TIMESTEPS = tuple(
    f"2030-01-{1 + hour // 24:02d}T{hour % 24:02d}:00" for hour in range(CFE_HOURS)
)
CFE_NODE = "DE1 0"
CFE_NEIGHBOUR = "FR1 0"
CFE_BUYER = "Germany"
CFE_NODE_LOAD_MW = 200.0
CFE_BUYER_LOAD_MW = 50.0
CFE_TARGET = 0.9
CFE_CHARGE_EFFICIENCY = 0.95
CFE_DISCHARGE_EFFICIENCY = 0.93


def build_wind_profile() -> FloatArray:
    return np.clip(np.random.default_rng(7).normal(0.35, 0.2, CFE_HOURS), 0.0, 1.0)


def build_solar_profile() -> FloatArray:
    return np.clip(np.sin(np.linspace(0.0, 4 * np.pi, CFE_HOURS)), 0.0, 1.0)


def build_neighbour_wind_profile() -> FloatArray:
    return np.clip(np.cos(np.linspace(0.0, 3 * np.pi, CFE_HOURS)), 0.0, 1.0)


CFE_WIND = build_wind_profile()
CFE_SOLAR = build_solar_profile()
CFE_NEIGHBOUR_WIND = build_neighbour_wind_profile()


def build_two_zone_network(name: str = "two-zone") -> Network:
    net = Network(name=name, framework="pypsa")
    net.set_timesteps(CFE_TIMESTEPS)
    _add_zones(net)
    _add_generators(net)
    _add_battery(net)
    return net


def _add_zones(net: Network) -> None:
    (
        net.add_component("Bus", CFE_NODE)
        .add_component("Bus", CFE_NEIGHBOUR)
        .add_component(
            "Load",
            f"{CFE_NODE} load",
            bus=CFE_NODE,
            carrier="electricity",
            p_set=[CFE_NODE_LOAD_MW] * CFE_HOURS,
        )
        .add_component(
            "Load",
            f"{CFE_NEIGHBOUR} load",
            bus=CFE_NEIGHBOUR,
            carrier="electricity",
            p_set=[120.0] * CFE_HOURS,
        )
        .add_component(
            "Line", "DE-FR", bus0=CFE_NODE, bus1=CFE_NEIGHBOUR, s_nom=100.0, x=0.1, r=0.01
        )
    )


def _add_generators(net: Network) -> None:
    (
        net.add_component(
            "Generator",
            f"{CFE_NODE} gas",
            bus=CFE_NODE,
            carrier="gas",
            p_nom=400.0,
            marginal_cost=70.0,
        )
        .add_component(
            "Generator",
            f"{CFE_NEIGHBOUR} gas",
            bus=CFE_NEIGHBOUR,
            carrier="gas",
            p_nom=300.0,
            marginal_cost=80.0,
        )
        .add_component(
            "Generator",
            f"{CFE_NODE} onwind",
            bus=CFE_NODE,
            carrier="onwind",
            p_nom=150.0,
            p_max_pu=list(CFE_WIND),
            capital_cost=1100.0,
            marginal_cost=0.1,
        )
        .add_component(
            "Generator",
            f"{CFE_NODE} solar",
            bus=CFE_NODE,
            carrier="solar",
            p_nom=120.0,
            p_max_pu=list(CFE_SOLAR),
            capital_cost=600.0,
            marginal_cost=0.05,
        )
        .add_component(
            "Generator",
            f"{CFE_NEIGHBOUR} onwind",
            bus=CFE_NEIGHBOUR,
            carrier="onwind",
            p_nom=180.0,
            p_max_pu=list(CFE_NEIGHBOUR_WIND),
            capital_cost=1000.0,
            marginal_cost=0.1,
        )
    )


def _add_battery(net: Network) -> None:
    (
        net.add_component("Bus", f"{CFE_NODE} battery", carrier="battery")
        .add_component(
            "Store",
            f"{CFE_NODE} battery",
            bus=f"{CFE_NODE} battery",
            carrier="battery",
            e_cyclic=True,
            e_nom=50.0,
            capital_cost=130.0,
        )
        .add_component(
            "Link",
            f"{CFE_NODE} battery charger",
            bus0=CFE_NODE,
            bus1=f"{CFE_NODE} battery",
            carrier="battery charger",
            efficiency=CFE_CHARGE_EFFICIENCY,
            capital_cost=160.0,
            p_nom=30.0,
        )
        .add_component(
            "Link",
            f"{CFE_NODE} battery discharger",
            bus0=f"{CFE_NODE} battery",
            bus1=CFE_NODE,
            carrier="battery discharger",
            efficiency=CFE_DISCHARGE_EFFICIENCY,
            marginal_cost=0.01,
            p_nom=30.0,
        )
    )
