"""The two-zone grid that the 24/7 CFE study runs on, as a Composer network.

The buyer's node carries one generator for each clean technology of the study's palette
p1, and a battery, because ``cfe.add_buyer`` copies the node's own cost and profile into
the buyer's PPA.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_models.float_array import FloatArray

from tz_ps_composer import Network

if TYPE_CHECKING:
    import pypsa

CFE_HOURS = 48
CFE_TIMESTEPS = tuple(
    f"2030-01-{1 + hour // 24:02d}T{hour % 24:02d}:00" for hour in range(CFE_HOURS)
)
CFE_NODE = "DE1 0"
CFE_NEIGHBOUR = "FR1 0"
CFE_BUYER = "Germany"
CFE_NODE_LOAD_MW = 200.0
CFE_NEIGHBOUR_LOAD_MW = 250.0
CFE_BUYER_LOAD_MW = 50.0
CFE_TARGET = 0.9
CFE_CHARGE_EFFICIENCY = 0.95
CFE_DISCHARGE_EFFICIENCY = 0.93
CFE_GAS_CARRIER = "gas"
CFE_GAS_FUEL_CARRIER = "gas fuel"
CFE_GAS_EFFICIENCY = 0.5
CFE_CLEAN_CARRIERS = ("onwind", "solar")
CFE_EMITTING_CARRIERS = ("gas",)


def build_wind_profile() -> FloatArray:
    return np.clip(np.random.default_rng(7).normal(0.35, 0.2, CFE_HOURS), 0.0, 1.0)


def build_solar_profile() -> FloatArray:
    return np.clip(np.sin(np.linspace(0.0, 4 * np.pi, CFE_HOURS)), 0.0, 1.0)


def build_neighbour_wind_profile() -> FloatArray:
    """Smaller than the node's, so the neighbour runs its gas in most hours and the
    electricity the node imports is not clean."""
    return np.clip(np.cos(np.linspace(0.0, 3 * np.pi, CFE_HOURS)), 0.0, 1.0) * 0.35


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
            p_set=[CFE_NEIGHBOUR_LOAD_MW] * CFE_HOURS,
        )
        .add_component(
            "Line", "DE-FR", bus0=CFE_NODE, bus1=CFE_NEIGHBOUR, s_nom=100.0, x=0.1, r=0.01
        )
    )


def _add_gas_plant(net: Network, zone: str, capacity_mw: float, fuel_price: float) -> None:
    """A gas plant is a bus of fuel and a link onto the electricity bus, as PyPSA-Eur
    builds one. `247-cfe` reads an emitter only as a link (`solve_network.py:1060-1062`),
    so a gas plant modelled as a generator would read as no emission at all.

    A link's ``p_nom`` bounds the fuel it takes, not the power it delivers, so both the
    fuel generator and the link are sized at ``capacity_mw`` divided by the efficiency.
    """
    fuel_mw = capacity_mw / CFE_GAS_EFFICIENCY
    (
        net.add_component("Bus", f"{zone} gas", carrier=CFE_GAS_FUEL_CARRIER)
        .add_component(
            "Generator",
            f"{zone} gas fuel",
            bus=f"{zone} gas",
            carrier=CFE_GAS_FUEL_CARRIER,
            p_nom=fuel_mw,
            marginal_cost=fuel_price,
        )
        .add_component(
            "Link",
            f"{zone} gas",
            bus0=f"{zone} gas",
            bus1=zone,
            carrier=CFE_GAS_CARRIER,
            efficiency=CFE_GAS_EFFICIENCY,
            p_nom=fuel_mw,
        )
    )


def _add_generators(net: Network) -> None:
    _add_gas_plant(net, CFE_NODE, capacity_mw=400.0, fuel_price=45.0)
    _add_gas_plant(net, CFE_NEIGHBOUR, capacity_mw=300.0, fuel_price=25.0)
    (
        net.add_component(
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


def solve_into_network(net: Network) -> Network:
    """Solve ``net`` in plain PyPSA and answer a Composer network that carries the
    results beside its inputs, as a workflow solve hands one back.

    No write path brings an output into a network, so the results go in through a
    document, the way a stored solved version loads.
    """
    from tz_ps_solver_pypsa._custom_constraints import (
        add_compiled_constraints,
        compile_constraints,
    )
    from tz_ps_solver_pypsa.statics import SolveMeasurements, build_pypsa_network
    from tz_ps_solver_pypsa.statics import build_solved_network as read_solution

    model = net.model
    built = build_pypsa_network(model)
    compiled = compile_constraints(model, model.constraints)
    built.optimize.create_model()
    add_compiled_constraints(built, built.snapshots, compiled)
    status, condition = built.optimize.solve_model(solver_name="highs")
    if (status, condition) != ("ok", "optimal"):
        raise AssertionError(f"the solve answered {status}, {condition}")
    measurements = SolveMeasurements(objective=float(built.objective or 0.0), seconds=0.0)
    return Network.parse_model(
        _build_document_with_outputs(net.model_dump(), read_solution(model, built, measurements))
    )


def solve_in_pypsa(net: Network) -> pypsa.Network:  # noqa: F821
    """The same solve, as the plain PyPSA network it ran on, for a reference to read."""
    from tz_ps_solver_pypsa._custom_constraints import (
        add_compiled_constraints,
        compile_constraints,
    )
    from tz_ps_solver_pypsa.statics import build_pypsa_network

    model = net.model
    built = build_pypsa_network(model)
    compiled = compile_constraints(model, model.constraints)
    built.optimize.create_model()
    add_compiled_constraints(built, built.snapshots, compiled)
    built.optimize.solve_model(solver_name="highs")
    return built


def _build_document_with_outputs(document: dict[str, Any], solved: Any) -> dict[str, Any]:
    document["status"] = solved.document["status"]
    document["metadata"] = {**document.get("metadata", {}), **solved.document["metadata"]}
    document["parameters"] = [
        *document["parameters"],
        *solved.document["parameters"],
        *_iterate_solved_series(solved.frames),
    ]
    return document


def _iterate_solved_series(frames: Any) -> Iterator[dict[str, Any]]:
    for solved_frame in frames:
        for name in solved_frame.frame.columns:
            yield {
                "component_type": solved_frame.component_type,
                "component_name": str(name),
                "attribute": solved_frame.attribute,
                "values": [float(value) for value in solved_frame.frame[name]],
            }
