"""A second implementation of the hourly supply loop, for the engine to be checked against.

The workflow engine runs the loop as a graph of steps. This module runs the same loop as a
plain Python function over a PyPSA network. Neither reads the other, so when the two agree
on the objective, the built capacity and the share of every hour, they agree about the loop
and not about one implementation's habits.

The grid import share of an hour is the share of that hour's grid import which comes from
the generators the study counts.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import pandas as pd
import pypsa

DC_CARRIER = "DC"


@dataclass(frozen=True)
class ConsumerInput:
    """Where the consumer sits and what it is allowed to build."""

    name: str
    node: str
    load_mw: float
    target: float
    counted_carriers: Sequence[str]
    other_carriers: Sequence[str]


def calculate_grid_supply(
    network: pypsa.Network,
    name: str,
    node: str,
    counted_techs: Sequence[str],
    others: Sequence[str],
) -> pd.Series[float]:
    """The share of each hour's grid import that comes from the counted generators.

    An hour that imports nothing has no share to report, and reads as 0.
    """
    grid = _list_grid_buses(network, name, node)
    country = _list_country_buses(network, node)
    counted = pd.Index(list(counted_techs))
    other = pd.Index(list(others))

    grid_counted = _calculate_counted_supply(network, grid, counted)
    grid_other = _calculate_delivered(network, grid, other)
    import_share = _calculate_ratio(grid_counted, grid_counted + grid_other)

    country_counted = _calculate_counted_supply(network, country, counted)
    country_other = _calculate_delivered(network, country, other)
    imported = _calculate_imports(network, name, node)

    supplied = country_counted + country_other + imported
    return _calculate_ratio(country_counted + imported * import_share, supplied)


def _list_grid_buses(network: pypsa.Network, name: str, node: str) -> pd.Index[str]:
    held = network.buses.index
    kept: pd.Index[str] = held[~held.str.contains(name) & ~held.str.contains(node)]
    return kept


def _list_country_buses(network: pypsa.Network, node: str) -> pd.Index[str]:
    held = network.buses.index
    kept: pd.Index[str] = held[held.str.contains(node)]
    return kept


def _calculate_counted_supply(
    network: pypsa.Network, buses: pd.Index[str], carriers: pd.Index[str]
) -> pd.Series[float]:
    """Counted supply reaches a bus from a generator, a link or a storage unit."""
    generators = network.generators.index[
        network.generators.bus.isin(buses) & network.generators.carrier.isin(carriers)
    ]
    units = network.storage_units.index[
        network.storage_units.bus.isin(buses) & network.storage_units.carrier.isin(carriers)
    ]
    generated: pd.Series[float] = network.generators_t.p[generators].sum(axis=1)
    discharged: pd.Series[float] = network.storage_units_t.p[units].sum(axis=1)
    delivered = _calculate_delivered(network, buses, carriers)
    total: pd.Series[float] = generated + delivered + discharged
    return total


def _calculate_delivered(
    network: pypsa.Network, buses: pd.Index[str], carriers: pd.Index[str]
) -> pd.Series[float]:
    """What links carry into the buses. `p1` is signed towards the link, so it is negated."""
    links = network.links.index[
        network.links.bus1.isin(buses) & network.links.carrier.isin(carriers)
    ]
    delivered: pd.Series[float] = -network.links_t.p1[links].sum(axis=1)
    return delivered


def _calculate_imports(network: pypsa.Network, name: str, node: str) -> pd.Series[float]:
    """What flows into the node from outside it.

    A line carries power both ways, so each direction subset is read on the port that
    stands at the node. The subset is summed and then clipped, because two lines of the
    subset that flow opposite ways cancel before any of it counts as an import. A DC link
    is clipped and then summed, because each link is its own interconnector.
    """
    lines = network.lines
    into_node = network.lines_t.p1.loc[:, lines.bus0.str.contains(node)].sum(axis=1)
    out_of_node = network.lines_t.p0.loc[:, lines.bus1.str.contains(node)].sum(axis=1)

    links = network.links
    is_interconnector = (links.carrier == DC_CARRIER) & ~links.index.str.contains(name)
    link_in = network.links_t.p1.loc[:, links.bus0.str.contains(node) & is_interconnector]
    link_out = network.links_t.p0.loc[:, links.bus1.str.contains(node) & is_interconnector]

    imported: pd.Series[float] = (
        into_node.clip(lower=0)
        + out_of_node.clip(lower=0)
        + link_in.clip(lower=0).sum(axis=1)
        + link_out.clip(lower=0).sum(axis=1)
    )
    return imported


def _calculate_ratio(top: pd.Series[float], bottom: pd.Series[float]) -> pd.Series[float]:
    """An hour with nothing on the bottom has no share to report, and reads as 0."""
    with np.errstate(divide="ignore", invalid="ignore"):
        answered = np.divide(top.to_numpy(dtype=float), bottom.to_numpy(dtype=float))
    return pd.Series(np.nan_to_num(answered, nan=0.0, posinf=0.0, neginf=0.0), index=top.index)
