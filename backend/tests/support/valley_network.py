"""The valley network, built in PyPSA itself with ``set_scenarios``. Its values are
invented. A wind farm in the north feeds a town in the south over a link, and a peaker
stands beside the town. In the last stochastic scenario the town needs more and the
peaker's fuel costs more."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import pandas as pd
import pypsa

WET = "Wet Year 2031"
DRY = "Année Sèche"
WET_KEY = "wet-year-2031"
DRY_KEY = "ann-e-s-che"
WEIGHTS: Mapping[str, float] = {WET: 0.7, DRY: 0.3}
TOWN = (2.0, 3.0, 4.0, 3.0)
DRY_TOWN = (2.5, 3.5, 4.5, 3.5)
PEAKER_COST = 70.0
DRY_PEAKER_COST = 120.0


def build_valley(
    weights: Mapping[str, float] = WEIGHTS, differing: Sequence[str] | None = None
) -> pypsa.Network:
    """``differing`` names each stochastic scenario that holds the higher cost and demand,
    the last one alone when it is not given."""
    network = pypsa.Network(name="valley")
    network.set_snapshots(pd.date_range("2031-03-01", periods=4, freq="h").to_list())
    network.add("Bus", ["north", "south"])
    network.add("Link", "tie", bus0="north", bus1="south", p_nom=3.0)
    network.add("Load", "town", bus="south", p_set=list(TOWN))
    network.add(
        "Generator",
        "wind",
        bus="north",
        p_nom_extendable=True,
        capital_cost=40.0,
        marginal_cost=1.0,
        p_max_pu=[0.3, 0.6, 0.9, 0.4],
    )
    network.add(
        "Generator",
        "peaker",
        bus="south",
        p_nom_extendable=True,
        capital_cost=15.0,
        marginal_cost=PEAKER_COST,
    )
    network.set_scenarios(dict(weights))
    for scenario in [list(network.scenarios)[-1]] if differing is None else differing:
        network.generators.loc[(scenario, "peaker"), "marginal_cost"] = DRY_PEAKER_COST
        network.loads_t.p_set[(scenario, "town")] = list(DRY_TOWN)
    return network


def build_valley_with_investment_periods() -> pypsa.Network:
    network = pypsa.Network(name="valley-periods")
    network.set_snapshots(pd.MultiIndex.from_product([[2030, 2040], ["t0", "t1"]]))  # type: ignore[arg-type]
    network.set_investment_periods([2030, 2040])
    network.add("Bus", "north")
    network.add("Generator", "wind", bus="north", p_nom=2.0)
    network.set_scenarios(dict(WEIGHTS))
    return network


def solve_in_pypsa(network: pypsa.Network) -> pypsa.Network:
    solved = network.optimize(
        solver_name="highs", log_to_console=False, include_objective_constant=False
    )
    # A file that already holds an objective would otherwise pass on the loaded value.
    assert solved == ("ok", "optimal"), solved
    return network
