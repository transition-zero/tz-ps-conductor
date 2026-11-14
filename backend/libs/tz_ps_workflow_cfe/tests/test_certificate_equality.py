"""The certificate bus of ``add_buyer`` against the CFE constraint of `247-cfe`.

Both forms start from the same grid network and solve in plain PyPSA. The certificate
form goes through the real path: the Composer network that ``add_buyer`` built, turned
into a PyPSA network by the PyPSA solver's own writer, with its custom constraints
compiled by the solver's own compiler.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass

import numpy as np
import pandas as pd
import pypsa
import pytest
from tz_ps_solver_pypsa._custom_constraints import add_compiled_constraints, compile_constraints
from tz_ps_solver_pypsa.statics import build_pypsa_network
from tz_ps_testing.cfe_study import (
    CFE_BUYER,
    CFE_BUYER_LOAD_MW,
    CFE_HOURS,
    CFE_NODE,
    CFE_SOLAR,
    CFE_TARGET,
    build_two_zone_network,
)
from tz_ps_testing.reference_247_cfe import BuyerInput, add_ci, build_extra_functionality
from tz_ps_workflow import HourlySeries
from tz_ps_workflow_cfe.steps import Technology, add_buyer, set_grid_cfe_share

from tz_ps_composer import Network

_LOWER_TARGET = 0.5

_PPA = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]
_CARRIERS = ("onwind", "solar")
_TOLERANCE_MW = 1e-6
_OBJECTIVE_TOLERANCE = 1e-4

_FLAT_SHARE = [0.0] * CFE_HOURS
_VARYING_SHARE = [float(value) for value in np.clip(0.3 + 0.4 * CFE_SOLAR, 0.0, 1.0)]


@dataclass(frozen=True)
class SolvedBuyer:
    objective: float
    onwind_mw: float
    solar_mw: float
    battery_mwh: float


def _solve(network: pypsa.Network, extra: Callable[..., None]) -> pypsa.Network:
    network.optimize.create_model()
    extra(network, network.snapshots)
    status, condition = network.optimize.solve_model(solver_name="highs")
    assert (status, condition) == ("ok", "optimal"), f"the solve answered {status}, {condition}"
    return network


def _read_buyer(network: pypsa.Network) -> SolvedBuyer:
    return SolvedBuyer(
        objective=float(network.objective or 0.0),
        onwind_mw=float(network.generators.at[f"{CFE_BUYER} onwind", "p_nom_opt"]),
        solar_mw=float(network.generators.at[f"{CFE_BUYER} solar", "p_nom_opt"]),
        battery_mwh=float(network.stores.at[f"{CFE_BUYER} battery", "e_nom_opt"]),
    )


def _solve_reference(grid: Network, share: Sequence[float]) -> SolvedBuyer:
    network = build_pypsa_network(grid.model)
    buyer = BuyerInput(
        node=CFE_NODE,
        buyer=CFE_BUYER,
        load_mw=CFE_BUYER_LOAD_MW,
        target=CFE_TARGET,
        excess_share=0.0,
        clean_carriers=_CARRIERS,
        has_battery=True,
    )
    add_ci(network, buyer)
    extra = build_extra_functionality(buyer, share)
    assert callable(extra)
    return _read_buyer(_solve(network, extra))


def _solve_certificates(
    grid: Network, share: Sequence[float], target: float = CFE_TARGET
) -> SolvedBuyer:
    with_buyer = add_buyer(
        grid,
        node=CFE_NODE,
        buyer=CFE_BUYER,
        load_mw=CFE_BUYER_LOAD_MW,
        target=target,
        technologies=_PPA,
    )
    set_grid_cfe_share(
        with_buyer,
        buyer=CFE_BUYER,
        share=HourlySeries(timesteps=with_buyer.timesteps, values=tuple(share)),
    )
    model = with_buyer.model
    network = build_pypsa_network(model)
    compiled = compile_constraints(model, model.constraints)

    def extra(built: pypsa.Network, snapshots: pd.Index) -> None:
        add_compiled_constraints(built, snapshots, compiled)

    return _read_buyer(_solve(network, extra))


@pytest.mark.parametrize(
    ("share", "share_id"),
    [(_FLAT_SHARE, "a grid counted as fully dirty"), (_VARYING_SHARE, "a varying grid share")],
    ids=["flat-share", "varying-share"],
)
def test_the_certificate_bus_answers_what_the_upstream_cfe_constraint_answers(
    grid: Network, share: Sequence[float], share_id: str
) -> None:
    reference = _solve_reference(grid, share)
    certificates = _solve_certificates(grid, share)

    assert certificates.objective == pytest.approx(reference.objective, abs=_OBJECTIVE_TOLERANCE), (
        share_id
    )
    assert certificates.onwind_mw == pytest.approx(reference.onwind_mw, abs=_TOLERANCE_MW)
    assert certificates.solar_mw == pytest.approx(reference.solar_mw, abs=_TOLERANCE_MW)
    assert certificates.battery_mwh == pytest.approx(reference.battery_mwh, abs=_TOLERANCE_MW)


def test_a_higher_target_builds_more_clean_capacity() -> None:
    """The certificate bus must bind on the target, or the test above would pass on a bus
    that ignores it, and on two unconstrained solves that happen to agree."""
    # add_buyer writes into the network it is given, so each solve takes its own.
    loose = _solve_certificates(build_two_zone_network(), _FLAT_SHARE, target=_LOWER_TARGET)
    tight = _solve_certificates(build_two_zone_network(), _FLAT_SHARE, target=CFE_TARGET)

    assert loose.onwind_mw + loose.solar_mw > 0.0
    assert tight.onwind_mw + tight.solar_mw > loose.onwind_mw + loose.solar_mw
