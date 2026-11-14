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
from tz_ps_workflow_cfe import (
    BuyerNotFoundError,
    Technology,
    UnreportablePremiumError,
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
