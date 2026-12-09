"""The two calculation steps against the reference loop own `calculate_grid_supply`.

The solved network both read is the same solve: the Conductor network goes to PyPSA once,
and the reference reads the PyPSA network while the step reads the Conductor one.
"""

from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.reference_loop import calculate_grid_supply
from tz_ps_testing.supply_study import (
    STUDY_CONSUMER,
    STUDY_CONSUMER_LOAD_MW,
    STUDY_HOURS,
    STUDY_NODE,
    STUDY_TARGET,
    SUPPLY_COUNTED_CARRIERS,
    SUPPLY_OTHER_CARRIERS,
    solve_in_pypsa,
    solve_into_network,
)
from tz_ps_workflow import HourlySeries
from tz_ps_workflow_supply import ConsumerNotFoundError, UnreportablePremiumError
from tz_ps_workflow_supply.steps import (
    Technology,
    add_consumer,
    calculate_consumer_results,
    calculate_import_share,
)

from tz_ps_conductor import Network

_CONTRACTED = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]
_COUNTED = list(SUPPLY_COUNTED_CARRIERS)
_OTHER = list(SUPPLY_OTHER_CARRIERS)
_HOUR_TOLERANCE = 1e-9


def _build_solved_consumer_network(grid: Network, **changes: object) -> Network:
    arguments: dict[str, object] = {
        "node": STUDY_NODE,
        "consumer": STUDY_CONSUMER,
        "load_mw": STUDY_CONSUMER_LOAD_MW,
        "target": STUDY_TARGET,
        "technologies": _CONTRACTED,
    }
    arguments.update(changes)
    return solve_into_network(add_consumer(grid, **arguments))  # type: ignore[arg-type]


def _calculate_share(solved: Network) -> HourlySeries:
    return calculate_import_share(
        solved,
        node=STUDY_NODE,
        consumer=STUDY_CONSUMER,
        counted_carriers=_COUNTED,
        other_carriers=_OTHER,
    )


def test_the_share_equals_the_oracle_hour_by_hour(grid: Network) -> None:
    with_consumer = add_consumer(
        grid,
        node=STUDY_NODE,
        consumer=STUDY_CONSUMER,
        load_mw=STUDY_CONSUMER_LOAD_MW,
        target=STUDY_TARGET,
        technologies=_CONTRACTED,
    )
    in_pypsa = solve_in_pypsa(with_consumer)
    solved = solve_into_network(with_consumer)

    share = _calculate_share(solved)

    expected = calculate_grid_supply(
        in_pypsa, name=STUDY_CONSUMER, node=STUDY_NODE, counted_techs=_COUNTED, others=_OTHER
    )
    assert share.timesteps == solved.timesteps
    assert share.values == pytest.approx(
        [float(value) for value in np.nan_to_num(expected.to_numpy(), nan=0.0)],
        abs=_HOUR_TOLERANCE,
    )


def test_the_share_is_a_number_for_each_hour_between_zero_and_one(grid: Network) -> None:
    solved = _build_solved_consumer_network(grid)

    share = _calculate_share(solved)

    assert len(share.values) == STUDY_HOURS
    assert all(0.0 <= value <= 1.0 for value in share.values), share.values


def test_the_share_reads_the_import_only_from_the_grid_side(grid: Network) -> None:
    """The consumer's own links sit at the node too, and counting one as an import would
    credit the consumer with its own counted supply twice."""
    solved = _build_solved_consumer_network(grid)

    share = _calculate_share(solved)
    without_the_consumer = calculate_import_share(
        solved,
        node=STUDY_NODE,
        consumer="Nobody",
        counted_carriers=_COUNTED,
        other_carriers=_OTHER,
    )

    assert share.values != without_the_consumer.values


def test_the_results_report_the_capacity_the_consumer_built(grid: Network) -> None:
    solved = _build_solved_consumer_network(grid)

    results = calculate_consumer_results(solved, base_objective=0.0, consumer=STUDY_CONSUMER)

    assert set(results) == {"onwind_mw", "solar_mw", "battery_mwh", "premium_eur_per_mwh"}
    assert results["onwind_mw"] > 0.0
    assert results["battery_mwh"] >= 0.0


def test_the_premium_is_the_difference_of_the_two_objectives_over_the_demand(
    grid: Network,
) -> None:
    base = solve_into_network(grid)
    solved = _build_solved_consumer_network(grid)
    base_objective = float(base.objective)

    results = calculate_consumer_results(
        solved, base_objective=base_objective, consumer=STUDY_CONSUMER
    )

    demand = STUDY_CONSUMER_LOAD_MW * STUDY_HOURS
    assert results["premium_eur_per_mwh"] == pytest.approx(
        (float(solved.objective) - base_objective) / demand
    )
    assert results["premium_eur_per_mwh"] > 0.0


def test_a_consumer_with_no_base_objective_cannot_report_a_premium(grid: Network) -> None:
    solved = _build_solved_consumer_network(grid)

    with pytest.raises(UnreportablePremiumError):
        calculate_consumer_results(solved, base_objective=None, consumer=STUDY_CONSUMER)


def test_results_for_a_consumer_the_network_does_not_hold_are_refused(grid: Network) -> None:
    solved = solve_into_network(grid)

    with pytest.raises(ConsumerNotFoundError):
        calculate_consumer_results(solved, base_objective=0.0, consumer="Nobody")


def test_a_share_for_a_consumer_with_a_capped_contract_still_reads(grid: Network) -> None:
    solved = _build_solved_consumer_network(grid, contracted_cap_mw=200.0)

    share = _calculate_share(solved)

    assert len(share.values) == STUDY_HOURS


@pytest.mark.parametrize("objective", [float("nan"), float("inf"), float("-inf")])
def test_a_base_objective_that_is_not_finite_cannot_report_a_premium(
    grid: Network, objective: float
) -> None:
    """A non-finite base objective would give a non-finite premium in the report."""
    solved = _build_solved_consumer_network(grid)

    with pytest.raises(UnreportablePremiumError):
        calculate_consumer_results(solved, base_objective=objective, consumer=STUDY_CONSUMER)


def test_an_emitting_generator_on_the_grid_matches_the_oracle(
    grid: Network,
) -> None:
    """Supply of a carrier the study does not count is read from Links alone, so a
    Generator of one on the grid must not lower the import share. Counting it would part
    the step from the oracle."""
    grid_bus = next(
        bus.name
        for bus in grid.list_components("Bus")
        if STUDY_CONSUMER not in bus.name and STUDY_NODE not in bus.name
    )
    grid.add_component(
        "Generator",
        f"{grid_bus} extra gas",
        bus=grid_bus,
        carrier=_OTHER[0],
        p_nom=200.0,
        marginal_cost=10.0,
    )
    solved = _build_solved_consumer_network(grid)

    share = np.asarray(_calculate_share(solved).values, dtype=float)
    reference = np.asarray(
        calculate_grid_supply(
            solve_in_pypsa(solved), STUDY_CONSUMER, STUDY_NODE, _COUNTED, _OTHER
        ).to_numpy(),
        dtype=float,
    )

    assert np.allclose(share, reference, atol=_HOUR_TOLERANCE)


def test_a_transit_node_with_opposing_line_flows_matches_the_oracle(
    grid: Network,
) -> None:
    """the reference loop sums a Line direction subset and clips the total, while it clips each DC
    Link and then sums. The two orders differ only when
    flows inside one subset oppose, so the node here is a transit route: a cheap third
    zone feeds it while it exports to the dear one, which puts an import and an export in
    the same subset."""
    (line,) = [
        held
        for held in grid.list_components("Line")
        if STUDY_NODE in str(getattr(held, "bus0", ""))
    ]
    line_bus0 = str(getattr(line, "bus0", ""))
    grid.add_component("Bus", "XX1 0", v_nom=380.0)
    grid.add_component(
        "Generator",
        "XX1 0 cheap",
        bus="XX1 0",
        carrier=_OTHER[0],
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
    solved = _build_solved_consumer_network(grid)

    share = np.asarray(_calculate_share(solved).values, dtype=float)
    reference = np.asarray(
        calculate_grid_supply(
            solve_in_pypsa(solved), STUDY_CONSUMER, STUDY_NODE, _COUNTED, _OTHER
        ).to_numpy(),
        dtype=float,
    )

    assert np.allclose(share, reference, atol=_HOUR_TOLERANCE)
