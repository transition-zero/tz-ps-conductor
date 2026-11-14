# SPDX-FileCopyrightText: 2023 Iegor Riepin, Tom Brown
#
# SPDX-License-Identifier: MIT
"""The 24/7 CFE study of `PyPSA/247-cfe`, as plain PyPSA, for one buyer.

Taken from `PyPSA/247-cfe@7d4c55f:scripts/solve_network.py`, under the MIT licence above.
It keeps `add_ci` for palette p1, `cfe_constraints`, `excess_constraints` and
`add_battery_constraints`, and leaves out every part that the study's main path does not
reach for one buyer: the other palettes, the virtual links, the demand shifting, the
national RES targets and the policies other than `cfe`.

`add_buyer` of `tz_ps_workflow_cfe` builds the same study from plain components, with a
certificate bus in place of the linopy constraint. `test_certificate_equality.py` solves
both and compares them.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd

if TYPE_CHECKING:
    import pypsa

# `solve_network.py:648-663`: large enough to keep the solve off an artifact, small
# enough to leave the PPA portfolio alone.
EXPORT_PRICE = 0.1
IMPORT_PRICE = 0.001
OPEN_CAPACITY_MW = 1e6


@dataclass(frozen=True)
class BuyerInput:
    """What `add_ci` reads from the node and from the config, for palette p1."""

    node: str
    buyer: str
    load_mw: float
    target: float
    excess_share: float
    clean_carriers: tuple[str, ...]
    has_battery: bool


def add_ci(network: pypsa.Network, buyer: BuyerInput) -> None:
    """`solve_network.py:630-800`, cut to palette p1 and one buyer."""
    network.add("Bus", buyer.buyer)
    network.add(
        "Link",
        f"{buyer.buyer} export",
        bus0=buyer.buyer,
        bus1=buyer.node,
        marginal_cost=EXPORT_PRICE,
        p_nom=OPEN_CAPACITY_MW,
    )
    network.add(
        "Link",
        f"{buyer.buyer} import",
        bus0=buyer.node,
        bus1=buyer.buyer,
        marginal_cost=IMPORT_PRICE,
        p_nom=OPEN_CAPACITY_MW,
    )
    hours = len(network.snapshots)
    network.add(
        "Load",
        f"{buyer.buyer} load",
        bus=buyer.buyer,
        carrier="electricity",
        p_set=np.full(hours, buyer.load_mw),
    )
    _set_the_node_load_without_the_buyer(network, buyer)
    for carrier in buyer.clean_carriers:
        _add_clean_generator(network, buyer, carrier)
    if buyer.has_battery:
        _add_battery(network, buyer)


def build_extra_functionality(buyer: BuyerInput, share: Sequence[float]) -> object:
    """The body of `extra_functionality` for `policy == "cfe"`, with one buyer and no
    virtual link and no demand shifting (`solve_network.py:1540-1570`)."""

    def extra_functionality(network: pypsa.Network, snapshots: pd.Index) -> None:
        if buyer.has_battery:
            add_battery_constraints(network, buyer)
        cfe_constraints(network, buyer, share)
        excess_constraints(network, buyer)

    return extra_functionality


def cfe_constraints(network: pypsa.Network, buyer: BuyerInput, share: Sequence[float]) -> None:
    """`solve_network.py:1276-1336`, with no virtual link and no demand shifting, so the
    flexibility term is zero."""
    weights = network.snapshot_weightings["generators"]
    grid_supply_cfe = pd.Series(list(share), index=network.snapshots)
    clean = [f"{buyer.buyer} {carrier}" for carrier in buyer.clean_carriers]
    generation = (network.model["Generator-p"].loc[:, clean] * weights).sum()
    storage = _build_storage_terms(network, buyer, weights)
    export = network.model["Link-p"].loc[:, [f"{buyer.buyer} export"]]
    imported = network.model["Link-p"].loc[:, [f"{buyer.buyer} import"]]
    grid = (
        (-1 * export * weights)
        + (
            imported
            * network.links.at[f"{buyer.buyer} import", "efficiency"]
            * grid_supply_cfe
            * weights
        )
    ).sum()
    total_load = (network.loads_t.p_set[f"{buyer.buyer} load"] * weights).sum()
    network.model.add_constraints(
        generation + storage + grid >= buyer.target * total_load,
        name=f"CFE_constraint_{buyer.buyer}",
    )


def excess_constraints(network: pypsa.Network, buyer: BuyerInput) -> None:
    """`solve_network.py:1338-1352`."""
    weights = network.snapshot_weightings["generators"]
    export = network.model["Link-p"].loc[:, [f"{buyer.buyer} export"]]
    total_load = (network.loads_t.p_set[f"{buyer.buyer} load"] * weights).sum()
    network.model.add_constraints(
        (export * weights).sum() <= buyer.excess_share * total_load,
        name=f"Excess_constraint_{buyer.buyer}",
    )


def add_battery_constraints(network: pypsa.Network, buyer: BuyerInput) -> None:
    """`solve_network.py:1468-1485`: the charger's size is the discharger's size times
    its efficiency."""
    chargers = [f"{buyer.buyer} battery charger"]
    dischargers = [f"{buyer.buyer} battery discharger"]
    efficiency = network.links.efficiency[dischargers].values
    left = (
        network.model["Link-p_nom"].loc[chargers]
        - network.model["Link-p_nom"].loc[dischargers] * efficiency
    )
    network.model.add_constraints(left == 0, name=f"Link-charger_ratio_{buyer.buyer}")


def _build_storage_terms(network: pypsa.Network, buyer: BuyerInput, weights: pd.Series) -> object:
    if not buyer.has_battery:
        return 0.0
    dischargers = [f"{buyer.buyer} battery discharger"]
    chargers = [f"{buyer.buyer} battery charger"]
    discharge = (
        network.model["Link-p"].loc[:, dischargers]
        * network.links.loc[dischargers, "efficiency"]
        * weights
    ).sum()
    charge = -1 * (network.model["Link-p"].loc[:, chargers] * weights).sum()
    return discharge + charge


def _set_the_node_load_without_the_buyer(network: pypsa.Network, buyer: BuyerInput) -> None:
    """`solve_network.py:674-675`: the buyer's load is a share of the node's own load."""
    node_load = _get_node_load_name(network, buyer.node)
    held = network.get_switchable_as_dense("Load", "p_set")[node_load]
    network.loads_t.p_set[node_load] = held.to_numpy() - buyer.load_mw


def _get_node_load_name(network: pypsa.Network, node: str) -> str:
    (name,) = network.loads.index[network.loads.bus == node]
    return str(name)


def _add_clean_generator(network: pypsa.Network, buyer: BuyerInput, carrier: str) -> None:
    (template,) = network.generators.index[
        (network.generators.bus == buyer.node) & (network.generators.carrier == carrier)
    ]
    profile = network.get_switchable_as_dense("Generator", "p_max_pu")[template]
    network.add(
        "Generator",
        f"{buyer.buyer} {carrier}",
        bus=buyer.buyer,
        carrier=carrier,
        p_nom_extendable=True,
        p_max_pu=profile.to_numpy(),
        capital_cost=network.generators.at[template, "capital_cost"],
        marginal_cost=network.generators.at[template, "marginal_cost"],
    )


def _add_battery(network: pypsa.Network, buyer: BuyerInput) -> None:
    store = f"{buyer.node} battery"
    charger = f"{buyer.node} battery charger"
    discharger = f"{buyer.node} battery discharger"
    network.add("Bus", f"{buyer.buyer} battery", carrier="battery")
    network.add(
        "Store",
        f"{buyer.buyer} battery",
        bus=f"{buyer.buyer} battery",
        carrier="battery",
        e_cyclic=True,
        e_nom_extendable=True,
        capital_cost=network.stores.at[store, "capital_cost"],
    )
    network.add(
        "Link",
        f"{buyer.buyer} battery charger",
        bus0=buyer.buyer,
        bus1=f"{buyer.buyer} battery",
        carrier="battery charger",
        efficiency=network.links.at[charger, "efficiency"],
        capital_cost=network.links.at[charger, "capital_cost"],
        p_nom_extendable=True,
    )
    network.add(
        "Link",
        f"{buyer.buyer} battery discharger",
        bus0=f"{buyer.buyer} battery",
        bus1=buyer.buyer,
        carrier="battery discharger",
        efficiency=network.links.at[discharger, "efficiency"],
        marginal_cost=network.links.at[discharger, "marginal_cost"],
        p_nom_extendable=True,
    )


def calculate_grid_cfe(
    n: pypsa.Network,
    name: str,
    node: str,
    clean_techs: Sequence[str],
    emitters: Sequence[str],
) -> pd.Series:
    """`solve_network.py:1030-1145`, with the config's two carrier lists given directly.

    The print of the describe() is left out; everything else is the upstream body.
    """
    grid_buses = n.buses.index[
        ~n.buses.index.str.contains(name) & ~n.buses.index.str.contains(node)
    ]
    country_buses = n.buses.index[n.buses.index.str.contains(node)]

    clean = pd.Index(list(clean_techs))
    emitting = pd.Index(list(emitters))

    clean_grid_generators = n.generators.index[
        n.generators.bus.isin(grid_buses) & n.generators.carrier.isin(clean)
    ]
    clean_grid_links = n.links.index[n.links.bus1.isin(grid_buses) & n.links.carrier.isin(clean)]
    clean_grid_storage_units = n.storage_units.index[
        n.storage_units.bus.isin(grid_buses) & n.storage_units.carrier.isin(clean)
    ]
    dirty_grid_links = n.links.index[n.links.bus1.isin(grid_buses) & n.links.carrier.isin(emitting)]

    clean_country_generators = n.generators.index[
        n.generators.bus.isin(country_buses) & n.generators.carrier.isin(clean)
    ]
    clean_country_links = n.links.index[
        n.links.bus1.isin(country_buses) & n.links.carrier.isin(clean)
    ]
    clean_country_storage_units = n.storage_units.index[
        n.storage_units.bus.isin(country_buses) & n.storage_units.carrier.isin(clean)
    ]
    dirty_country_links = n.links.index[
        n.links.bus1.isin(country_buses) & n.links.carrier.isin(emitting)
    ]

    clean_grid_gens = n.generators_t.p[clean_grid_generators].sum(axis=1)
    clean_grid_ls = -n.links_t.p1[clean_grid_links].sum(axis=1)
    clean_grid_sus = n.storage_units_t.p[clean_grid_storage_units].sum(axis=1)
    clean_grid_resources = clean_grid_gens + clean_grid_ls + clean_grid_sus

    dirty_grid_resources = -n.links_t.p1[dirty_grid_links].sum(axis=1)

    import_cfe = clean_grid_resources / (clean_grid_resources + dirty_grid_resources)
    import_cfe = np.nan_to_num(import_cfe, nan=0.0)

    clean_country_gens = n.generators_t.p[clean_country_generators].sum(axis=1)
    clean_country_ls = -n.links_t.p1[clean_country_links].sum(axis=1)
    clean_country_sus = n.storage_units_t.p[clean_country_storage_units].sum(axis=1)
    clean_country_resources = clean_country_gens + clean_country_ls + clean_country_sus

    dirty_country_resources = -n.links_t.p1[dirty_country_links].sum(axis=1)

    line_imp_subsetA = n.lines_t.p1.loc[:, n.lines.bus0.str.contains(node)].sum(axis=1)
    line_imp_subsetB = n.lines_t.p0.loc[:, n.lines.bus1.str.contains(node)].sum(axis=1)
    line_imp_subsetA[line_imp_subsetA < 0] = 0.0
    line_imp_subsetB[line_imp_subsetB < 0] = 0.0

    links_imp_subsetA = (
        n.links_t.p1.loc[
            :,
            (
                n.links.bus0.str.contains(node)
                & (n.links.carrier == "DC")
                & ~(n.links.index.str.contains(name))
            ),
        ]
        .clip(lower=0)
        .sum(axis=1)
    )
    links_imp_subsetB = (
        n.links_t.p0.loc[
            :,
            (
                n.links.bus1.str.contains(node)
                & (n.links.carrier == "DC")
                & ~(n.links.index.str.contains(name))
            ),
        ]
        .clip(lower=0)
        .sum(axis=1)
    )

    country_import = line_imp_subsetA + line_imp_subsetB + links_imp_subsetA + links_imp_subsetB

    grid_supply_cfe: pd.Series = (clean_country_resources + country_import * import_cfe) / (
        clean_country_resources + dirty_country_resources + country_import
    )

    return grid_supply_cfe
