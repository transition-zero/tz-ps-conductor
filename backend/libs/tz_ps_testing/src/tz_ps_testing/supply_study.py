"""The two-zone grid that the hourly supply study runs on, as a Composer network.

The consumer's node carries one generator for each technology the study offers, and a
battery, because ``supply.add_consumer`` copies the node's own cost and profile into the
consumer's contracted supply.
"""

from __future__ import annotations

import numpy as np
from tz_ps_models.float_array import FloatArray

from tz_ps_composer import Network

STUDY_HOURS = 48
STUDY_TIMESTEPS = tuple(
    f"2030-01-{1 + hour // 24:02d}T{hour % 24:02d}:00" for hour in range(STUDY_HOURS)
)
STUDY_NODE = "DE1 0"
STUDY_NEIGHBOUR = "FR1 0"
STUDY_CONSUMER = "Germany"
STUDY_NODE_LOAD_MW = 200.0
STUDY_CONSUMER_LOAD_MW = 50.0
STUDY_TARGET = 0.9
STUDY_CHARGE_EFFICIENCY = 0.95
STUDY_DISCHARGE_EFFICIENCY = 0.93


def build_wind_profile() -> FloatArray:
    return np.clip(np.random.default_rng(7).normal(0.35, 0.2, STUDY_HOURS), 0.0, 1.0)


def build_solar_profile() -> FloatArray:
    return np.clip(np.sin(np.linspace(0.0, 4 * np.pi, STUDY_HOURS)), 0.0, 1.0)


def build_neighbour_wind_profile() -> FloatArray:
    return np.clip(np.cos(np.linspace(0.0, 3 * np.pi, STUDY_HOURS)), 0.0, 1.0)


STUDY_WIND = build_wind_profile()
STUDY_SOLAR = build_solar_profile()
STUDY_NEIGHBOUR_WIND = build_neighbour_wind_profile()


def build_two_zone_network(name: str = "two-zone") -> Network:
    net = Network(name=name, framework="pypsa")
    net.set_timesteps(STUDY_TIMESTEPS)
    _add_zones(net)
    _add_generators(net)
    _add_battery(net)
    return net


def _add_zones(net: Network) -> None:
    (
        net.add_component("Bus", STUDY_NODE)
        .add_component("Bus", STUDY_NEIGHBOUR)
        .add_component(
            "Load",
            f"{STUDY_NODE} load",
            bus=STUDY_NODE,
            carrier="electricity",
            p_set=[STUDY_NODE_LOAD_MW] * STUDY_HOURS,
        )
        .add_component(
            "Load",
            f"{STUDY_NEIGHBOUR} load",
            bus=STUDY_NEIGHBOUR,
            carrier="electricity",
            p_set=[120.0] * STUDY_HOURS,
        )
        .add_component(
            "Line", "DE-FR", bus0=STUDY_NODE, bus1=STUDY_NEIGHBOUR, s_nom=100.0, x=0.1, r=0.01
        )
    )


def _add_generators(net: Network) -> None:
    (
        net.add_component(
            "Generator",
            f"{STUDY_NODE} gas",
            bus=STUDY_NODE,
            carrier="gas",
            p_nom=400.0,
            marginal_cost=70.0,
        )
        .add_component(
            "Generator",
            f"{STUDY_NEIGHBOUR} gas",
            bus=STUDY_NEIGHBOUR,
            carrier="gas",
            p_nom=300.0,
            marginal_cost=80.0,
        )
        .add_component(
            "Generator",
            f"{STUDY_NODE} onwind",
            bus=STUDY_NODE,
            carrier="onwind",
            p_nom=150.0,
            p_max_pu=list(STUDY_WIND),
            capital_cost=1100.0,
            marginal_cost=0.1,
        )
        .add_component(
            "Generator",
            f"{STUDY_NODE} solar",
            bus=STUDY_NODE,
            carrier="solar",
            p_nom=120.0,
            p_max_pu=list(STUDY_SOLAR),
            capital_cost=600.0,
            marginal_cost=0.05,
        )
        .add_component(
            "Generator",
            f"{STUDY_NEIGHBOUR} onwind",
            bus=STUDY_NEIGHBOUR,
            carrier="onwind",
            p_nom=180.0,
            p_max_pu=list(STUDY_NEIGHBOUR_WIND),
            capital_cost=1000.0,
            marginal_cost=0.1,
        )
    )


def _add_battery(net: Network) -> None:
    (
        net.add_component("Bus", f"{STUDY_NODE} battery", carrier="battery")
        .add_component(
            "Store",
            f"{STUDY_NODE} battery",
            bus=f"{STUDY_NODE} battery",
            carrier="battery",
            e_cyclic=True,
            e_nom=50.0,
            capital_cost=130.0,
        )
        .add_component(
            "Link",
            f"{STUDY_NODE} battery charger",
            bus0=STUDY_NODE,
            bus1=f"{STUDY_NODE} battery",
            carrier="battery charger",
            efficiency=STUDY_CHARGE_EFFICIENCY,
            capital_cost=160.0,
            p_nom=30.0,
        )
        .add_component(
            "Link",
            f"{STUDY_NODE} battery discharger",
            bus0=f"{STUDY_NODE} battery",
            bus1=STUDY_NODE,
            carrier="battery discharger",
            efficiency=STUDY_DISCHARGE_EFFICIENCY,
            marginal_cost=0.01,
            p_nom=30.0,
        )
    )
