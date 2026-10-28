from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME

_TIMESTEPS = ("t0", "t1", "t2")

VIC_LOAD = (50.0, 80.0, 60.0)

SA_LOAD = (30.0, 40.0, 20.0)


def _three_node_components() -> list[dict[str, Any]]:
    """VIC and SA joined by an extendable link, and a battery at VIC charged and discharged
    through two links. Wind costs more to build than solar and gas, so a solve with no
    constraint builds little of it, and the discharger is cheaper than the charger."""
    return [
        {"component_type": "Bus", "name": "VIC"},
        {"component_type": "Bus", "name": "VIC battery"},
        {"component_type": "Bus", "name": "SA"},
        {"component_type": "Load", "name": "vic_load", "bus": "VIC", "p_set": list(VIC_LOAD)},
        {"component_type": "Load", "name": "sa_load", "bus": "SA", "p_set": list(SA_LOAD)},
        {
            "component_type": "Generator",
            "name": "vic_gas",
            "bus": "VIC",
            "carrier": "gas",
            "p_nom_extendable": True,
            "capital_cost": 5.0,
            "marginal_cost": 60.0,
        },
        {
            "component_type": "Generator",
            "name": "vic_wind",
            "bus": "VIC",
            "carrier": "wind",
            "p_nom_extendable": True,
            "capital_cost": 100.0,
            "p_max_pu": [0.9, 0.1, 0.5],
        },
        {
            "component_type": "Generator",
            "name": "sa_solar",
            "bus": "SA",
            "carrier": "solar",
            "p_nom_extendable": True,
            "capital_cost": 30.0,
            "p_max_pu": [0.0, 0.8, 0.6],
        },
        {
            "component_type": "Generator",
            "name": "sa_gas",
            "bus": "SA",
            "carrier": "gas",
            "p_nom": 200.0,
            "marginal_cost": 70.0,
        },
        {
            "component_type": "Link",
            "name": "vic_sa",
            "bus0": "VIC",
            "bus1": "SA",
            "p_nom_extendable": True,
            "p_min_pu": -1.0,
            "capital_cost": 2.0,
        },
        {
            "component_type": "Store",
            "name": "vic_battery",
            "bus": "VIC battery",
            "e_nom_extendable": True,
            "e_cyclic": True,
            "capital_cost": 1.0,
        },
        {
            "component_type": "Link",
            "name": "vic_charger",
            "bus0": "VIC",
            "bus1": "VIC battery",
            "carrier": "battery charger",
            "efficiency": 0.9,
            "p_nom_extendable": True,
            "capital_cost": 3.0,
        },
        {
            "component_type": "Link",
            "name": "vic_discharger",
            "bus0": "VIC battery",
            "bus1": "VIC",
            "carrier": "battery discharger",
            "efficiency": 0.9,
            "p_nom_extendable": True,
            "capital_cost": 1.0,
        },
    ]


def _three_node_network(
    *constraints: tuple[str, str], extra: tuple[dict[str, Any], ...] = ()
) -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "three-node",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": list(_TIMESTEPS),
            "components": [*_three_node_components(), *extra],
            "constraints": [
                {"name": name, "expression": expression} for name, expression in constraints
            ],
        }
    )


@pytest.fixture(scope="session")
def build_three_node_network() -> Callable[..., NetworkModel]:
    """VIC and SA with gas, wind, solar and a battery, as ``_three_node_components`` says,
    holding the constraints given as (name, expression) pairs."""
    return _three_node_network
