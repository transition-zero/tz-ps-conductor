"""The two calculation steps against `247-cfe`'s own `calculate_grid_cfe`.

The solved network both read is the same solve: the Composer network goes to PyPSA once,
and the reference reads the PyPSA network while the step reads the Composer one.
"""

from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.cfe_study import (
    CFE_BUYER,
    CFE_BUYER_LOAD_MW,
    CFE_CLEAN_CARRIERS,
    CFE_EMITTING_CARRIERS,
    CFE_HOURS,
    CFE_NODE,
    CFE_TARGET,
    solve_in_pypsa,
    solve_into_network,
)
from tz_ps_testing.reference_247_cfe import calculate_grid_cfe
from tz_ps_workflow import HourlySeries
from tz_ps_workflow_cfe import BuyerNotFoundError, UnreportablePremiumError
from tz_ps_workflow_cfe.steps import (
    Technology,
    add_buyer,
    calculate_buyer_results,
    calculate_grid_cfe_share,
)

from tz_ps_composer import Network

_PPA = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]
_CLEAN = list(CFE_CLEAN_CARRIERS)
_EMITTING = list(CFE_EMITTING_CARRIERS)
_HOUR_TOLERANCE = 1e-9


def _build_solved_buyer_network(grid: Network, **changes: object) -> Network:
    arguments: dict[str, object] = {
        "node": CFE_NODE,
        "buyer": CFE_BUYER,
        "load_mw": CFE_BUYER_LOAD_MW,
        "target": CFE_TARGET,
        "technologies": _PPA,
    }
    arguments.update(changes)
    return solve_into_network(add_buyer(grid, **arguments))  # type: ignore[arg-type]


def _calculate_share(solved: Network) -> HourlySeries:
    return calculate_grid_cfe_share(
        solved,
        node=CFE_NODE,
        buyer=CFE_BUYER,
        clean_carriers=_CLEAN,
        emitting_carriers=_EMITTING,
    )


def test_the_share_equals_the_upstream_calculation_hour_by_hour(grid: Network) -> None:
    with_buyer = add_buyer(
        grid,
        node=CFE_NODE,
        buyer=CFE_BUYER,
        load_mw=CFE_BUYER_LOAD_MW,
        target=CFE_TARGET,
        technologies=_PPA,
    )
    in_pypsa = solve_in_pypsa(with_buyer)
    solved = solve_into_network(with_buyer)

    share = _calculate_share(solved)

    expected = calculate_grid_cfe(
        in_pypsa, name=CFE_BUYER, node=CFE_NODE, clean_techs=_CLEAN, emitters=_EMITTING
    )
    assert share.timesteps == solved.timesteps
    assert share.values == pytest.approx(
        [float(value) for value in np.nan_to_num(expected.to_numpy(), nan=0.0)],
        abs=_HOUR_TOLERANCE,
    )


def test_the_share_is_a_number_for_each_hour_between_zero_and_one(grid: Network) -> None:
    solved = _build_solved_buyer_network(grid)

    share = _calculate_share(solved)

    assert len(share.values) == CFE_HOURS
    assert all(0.0 <= value <= 1.0 for value in share.values), share.values


def test_the_share_reads_the_import_only_from_the_grid_side(grid: Network) -> None:
    """The buyer's own links sit at the node too, and counting one as an import would
    credit the buyer with its own clean supply twice."""
    solved = _build_solved_buyer_network(grid)

    share = _calculate_share(solved)
    without_the_buyer = calculate_grid_cfe_share(
        solved,
        node=CFE_NODE,
        buyer="Nobody",
        clean_carriers=_CLEAN,
        emitting_carriers=_EMITTING,
    )

    assert share.values != without_the_buyer.values


def test_the_results_report_the_capacity_the_buyer_built(grid: Network) -> None:
    solved = _build_solved_buyer_network(grid)

    results = calculate_buyer_results(solved, base_objective=0.0, buyer=CFE_BUYER)

    assert set(results) == {"onwind_mw", "solar_mw", "battery_mwh", "premium_eur_per_mwh"}
    assert results["onwind_mw"] > 0.0
    assert results["battery_mwh"] >= 0.0


def test_the_premium_is_the_difference_of_the_two_objectives_over_the_demand(
    grid: Network,
) -> None:
    base = solve_into_network(grid)
    solved = _build_solved_buyer_network(grid)
    base_objective = float(base.objective)

    results = calculate_buyer_results(solved, base_objective=base_objective, buyer=CFE_BUYER)

    demand = CFE_BUYER_LOAD_MW * CFE_HOURS
    assert results["premium_eur_per_mwh"] == pytest.approx(
        (float(solved.objective) - base_objective) / demand
    )
    assert results["premium_eur_per_mwh"] > 0.0


def test_a_buyer_with_no_base_objective_cannot_report_a_premium(grid: Network) -> None:
    solved = _build_solved_buyer_network(grid)

    with pytest.raises(UnreportablePremiumError):
        calculate_buyer_results(solved, base_objective=None, buyer=CFE_BUYER)


def test_results_for_a_buyer_the_network_does_not_hold_are_refused(grid: Network) -> None:
    solved = solve_into_network(grid)

    with pytest.raises(BuyerNotFoundError):
        calculate_buyer_results(solved, base_objective=0.0, buyer="Nobody")


def test_a_share_for_a_buyer_with_a_capped_ppa_still_reads(grid: Network) -> None:
    solved = _build_solved_buyer_network(grid, ppa_cap_mw=200.0)

    share = _calculate_share(solved)

    assert len(share.values) == CFE_HOURS


@pytest.mark.parametrize("objective", [float("nan"), float("inf"), float("-inf")])
def test_a_base_objective_that_is_not_finite_cannot_report_a_premium(
    grid: Network, objective: float
) -> None:
    """A non-finite base objective would give a non-finite premium in the report."""
    solved = _build_solved_buyer_network(grid)

    with pytest.raises(UnreportablePremiumError):
        calculate_buyer_results(solved, base_objective=objective, buyer=CFE_BUYER)


def test_an_emitting_generator_on_the_grid_matches_the_upstream_calculation(
    grid: Network,
) -> None:
    """`247-cfe` reads emitting supply from Links alone (`solve_network.py:1046`), so an
    emitting Generator on the grid must not lower the import share. Counting it would
    part this calculation from the reference."""
    grid_bus = next(
        bus.name
        for bus in grid.list_components("Bus")
        if CFE_BUYER not in bus.name and CFE_NODE not in bus.name
    )
    grid.add_component(
        "Generator",
        f"{grid_bus} extra gas",
        bus=grid_bus,
        carrier=_EMITTING[0],
        p_nom=200.0,
        marginal_cost=10.0,
    )
    solved = _build_solved_buyer_network(grid)

    share = np.asarray(_calculate_share(solved).values, dtype=float)
    reference = np.asarray(
        calculate_grid_cfe(
            solve_in_pypsa(solved), CFE_BUYER, CFE_NODE, _CLEAN, _EMITTING
        ).to_numpy(),
        dtype=float,
    )

    assert np.allclose(share, reference, atol=_HOUR_TOLERANCE)


def test_a_transit_node_with_opposing_line_flows_matches_the_upstream_calculation(
    grid: Network,
) -> None:
    """`247-cfe` sums a Line direction subset and clips the total, while it clips each DC
    Link and then sums (`solve_network.py:1107-1136`). The two orders differ only when
    flows inside one subset oppose, so the node here is a transit route: a cheap third
    zone feeds it while it exports to the dear one, which puts an import and an export in
    the same subset."""
    (line,) = [
        held for held in grid.list_components("Line") if CFE_NODE in str(getattr(held, "bus0", ""))
    ]
    line_bus0 = str(getattr(line, "bus0", ""))
    grid.add_component("Bus", "XX1 0", v_nom=380.0)
    grid.add_component(
        "Generator",
        "XX1 0 cheap",
        bus="XX1 0",
        carrier=_EMITTING[0],
        p_nom=400.0,
        marginal_cost=1.0,
    )
    grid.add_component(
        "Line",
        "DE-XX",
        bus0=line_bus0,
        bus1="XX1 0",
        s_nom=300.0,
        x=float(getattr(line, "x", 0.1)),
        r=float(getattr(line, "r", 0.01)),
    )
    solved = _build_solved_buyer_network(grid)

    share = np.asarray(_calculate_share(solved).values, dtype=float)
    reference = np.asarray(
        calculate_grid_cfe(
            solve_in_pypsa(solved), CFE_BUYER, CFE_NODE, _CLEAN, _EMITTING
        ).to_numpy(),
        dtype=float,
    )

    assert np.allclose(share, reference, atol=_HOUR_TOLERANCE)
