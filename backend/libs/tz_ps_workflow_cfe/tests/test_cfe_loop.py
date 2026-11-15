"""The 24/7 CFE study for one target, run through the engine, against `247-cfe`.

This is the proving workflow of milestone 6 without its branches: one CFE target, a loop
of a fixed number of passes, and the report of one buyer. Milestone 3 adds the branches
that make one run cover several targets.

The run goes through the real path: the durable runtime, the runner and the PyPSA solver,
so the certificate bus of ``add_buyer`` and the hourly ``efficiency2`` that
``set_grid_cfe_share`` writes both cross the solver's own writer.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pypsa
import pytest
from tz_ps_models import WorkflowRunStatus
from tz_ps_testing.cfe_study import (
    CFE_BUYER,
    CFE_BUYER_LOAD_MW,
    CFE_CLEAN_CARRIERS,
    CFE_EMITTING_CARRIERS,
    CFE_HOURS,
    CFE_NODE,
    CFE_TARGET,
    build_two_zone_network,
)
from tz_ps_testing.reference_247_cfe import (
    BuyerInput,
    add_ci,
    build_extra_functionality,
    calculate_grid_cfe,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    HourlySeries,
    LoopBody,
    LoopInput,
    Output,
    PassNumber,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow.graph import NodeStatus
from tz_ps_workflow.steps import SolveResult, load, solve
from tz_ps_workflow_cfe.steps import (
    Technology,
    add_buyer,
    calculate_buyer_results,
    calculate_grid_cfe_share,
    set_grid_cfe_share,
)

from tz_ps_composer import Network, Project

RUN_PROJECT_NAME = RUN_PROJECT
PASSES = 2
_PPA = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]
_CLEAN = list(CFE_CLEAN_CARRIERS)
_EMITTING = list(CFE_EMITTING_CARRIERS)
_REPORT_TOLERANCE = 0.01
_RUN_SECONDS = 600.0


@dataclass(frozen=True)
class ReferenceRun:
    network: pypsa.Network
    objective: float
    base_objective: float


def build_cfe_workflow() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(PassNumber() >= Var("passes"), value=Output("solve").network)
        .add_step(
            "share",
            calculate_grid_cfe_share,
            Output("solve").network,
            node=CFE_NODE,
            buyer=CFE_BUYER,
            clean_carriers=_CLEAN,
            emitting_carriers=_EMITTING,
        )
        .add_step(
            "set-share", set_grid_cfe_share, LoopInput(), buyer=CFE_BUYER, share=Output("share")
        )
    )
    return (
        Workflow("cfe-247")
        .add_network_variable("base", framework="pypsa")
        .add_variable("passes", int, default=PASSES)
        .add_variable("buyer_load_mw", float, default=CFE_BUYER_LOAD_MW)
        .add_step("load", load, Var("base"))
        .add_step("base-solve", solve)
        .add_step(
            "add-buyer",
            add_buyer,
            Output("base-solve").network,
            node=CFE_NODE,
            buyer=CFE_BUYER,
            load_mw=Var("buyer_load_mw"),
            target=CFE_TARGET,
            technologies=_PPA,
        )
        .add_loop_until("cfe-loop", max_passes=Var("passes"), body=body)
        .add_step(
            "results",
            calculate_buyer_results,
            Output("cfe-loop"),
            base_objective=Output("base-solve").objective,
            buyer=CFE_BUYER,
        )
    )


@pytest.fixture
def base(run_project: Project) -> Network:
    net = build_two_zone_network()
    net.project_name = RUN_PROJECT
    net.save(title="v1")
    return Project.get(RUN_PROJECT).get_network(net.name)


def _run_the_study(base: Network) -> WorkflowRun:
    run = build_cfe_workflow().run(project=RUN_PROJECT, base=base, passes=PASSES)
    return get_finished_run(run, seconds=_RUN_SECONDS)


def _build_buyer_input() -> BuyerInput:
    return BuyerInput(
        node=CFE_NODE,
        buyer=CFE_BUYER,
        load_mw=CFE_BUYER_LOAD_MW,
        target=CFE_TARGET,
        excess_share=0.0,
        clean_carriers=tuple(_CLEAN),
        has_battery=True,
    )


def _solve_the_reference() -> ReferenceRun:
    """`247-cfe`'s own loop: every pass solves with the share the pass before measured,
    and pass 1 starts from a grid counted as fully dirty
    (`solve_network.py:1584-1613`)."""
    from tz_ps_solver_pypsa.statics import build_pypsa_network

    buyer = _build_buyer_input()
    base_objective = _solve_the_base()
    share = [0.0] * CFE_HOURS
    network = build_pypsa_network(build_two_zone_network().model)
    for _ in range(PASSES):
        network = build_pypsa_network(build_two_zone_network().model)
        add_ci(network, buyer)
        network.optimize.create_model()
        build_extra_functionality(buyer, share)(network, network.snapshots)  # type: ignore[operator]
        network.optimize.solve_model(solver_name="highs")
        share = [
            float(value)
            for value in np.nan_to_num(
                calculate_grid_cfe(
                    network,
                    name=CFE_BUYER,
                    node=CFE_NODE,
                    clean_techs=_CLEAN,
                    emitters=_EMITTING,
                ).to_numpy(),
                nan=0.0,
            )
        ]
    return ReferenceRun(network, float(network.objective or 0.0), base_objective)


def _solve_the_first_pass() -> float:
    """`247-cfe`'s pass 1 alone: the buyer added, and the grid counted as fully dirty."""
    from tz_ps_solver_pypsa.statics import build_pypsa_network

    buyer = _build_buyer_input()
    network = build_pypsa_network(build_two_zone_network().model)
    add_ci(network, buyer)
    network.optimize.create_model()
    build_extra_functionality(buyer, [0.0] * CFE_HOURS)(network, network.snapshots)  # type: ignore[operator]
    network.optimize.solve_model(solver_name="highs")
    return float(network.objective or 0.0)


def _solve_the_base() -> float:
    from tz_ps_solver_pypsa.statics import build_pypsa_network

    network = build_pypsa_network(build_two_zone_network().model)
    network.optimize(solver_name="highs")
    return float(network.objective or 0.0)


def _read_reference_results(reference: ReferenceRun) -> dict[str, float]:
    network = reference.network
    demand = CFE_BUYER_LOAD_MW * CFE_HOURS
    return {
        "onwind_mw": float(network.generators.at[f"{CFE_BUYER} onwind", "p_nom_opt"]),
        "solar_mw": float(network.generators.at[f"{CFE_BUYER} solar", "p_nom_opt"]),
        "battery_mwh": float(network.stores.at[f"{CFE_BUYER} battery", "e_nom_opt"]),
        "premium_eur_per_mwh": (reference.objective - reference.base_objective) / demand,
    }


def test_the_study_runs_every_pass_of_its_loop(base: Network) -> None:
    run = _run_the_study(base)

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, run.get_status()
    keys = [record.step_key for record in run.list_step_statuses()]
    assert "cfe-loop/1/share" in keys
    assert f"cfe-loop/{PASSES}/solve" in keys


def test_the_last_pass_stops_after_its_solve(base: Network) -> None:
    """The loop gives the solved network, so the report reads a solve and not a network
    that a later step changed."""
    run = _run_the_study(base)

    nodes = {node.step_key: node.status for node in run.list_node_statuses()}
    assert nodes[f"cfe-loop/{PASSES}/solve"] is NodeStatus.SUCCEEDED
    assert nodes[f"cfe-loop/{PASSES}/share"] is NodeStatus.SKIPPED
    assert nodes[f"cfe-loop/{PASSES}/set-share"] is NodeStatus.SKIPPED


def test_the_first_pass_is_equal_to_the_reference(base: Network) -> None:
    """Pass 1 solves the same model as `247-cfe`'s pass 1, both with a grid counted as
    fully dirty, so their objectives agree to the solver's own tolerance."""
    run = _run_the_study(base)

    first = run.get_step_output("cfe-loop/1/solve")

    assert isinstance(first, SolveResult) and first.objective is not None
    assert first.objective == pytest.approx(_solve_the_first_pass(), rel=1e-9)


def test_the_report_is_equal_to_the_reference(base: Network) -> None:
    """Within the tolerance that the study's own degeneracy allows.

    Pass 1 of both reaches the same objective at a different optimal dispatch. The LP has
    several: the buyer's wind and the node's wind carry the same cost and the same
    profile, because the buyer's copy takes the node's, so swapping their output is free.
    `calculate_grid_cfe` reads the dispatch, so the share that pass 2 starts from differs
    by up to about 0.18 in an hour, and each reported number then differs by under 1%.
    The study is that sensitive, and `247-cfe` is too, so 1% is the claim this test makes.
    """
    run = _run_the_study(base)
    reference = _read_reference_results(_solve_the_reference())

    results = run.get_step_output("results")

    assert isinstance(results, dict)
    for key in ("onwind_mw", "solar_mw", "battery_mwh", "premium_eur_per_mwh"):
        assert results[key] == pytest.approx(reference[key], rel=_REPORT_TOLERANCE), key


def test_the_share_of_each_pass_reaches_the_pass_after_it(base: Network) -> None:
    """Pass 1 counts the grid as fully dirty, as `247-cfe` does, and pass 2 solves with
    the share that pass 1 measured.

    The share reaches the solve as the import link's ``efficiency2``, so that is what the
    last pass's network must carry. Asserting the types alone would hold even with
    ``set-share`` dropped from the loop, and then the test would not watch what it names.
    """
    run = _run_the_study(base)

    first = run.get_step_output("cfe-loop/1/share")
    last = run.get_step_output(f"cfe-loop/{PASSES}/solve")

    assert isinstance(first, HourlySeries)
    assert any(value > 0.0 for value in first.values)
    assert isinstance(last, SolveResult)
    solved_with = last.network.get_component_handle("Link", f"{CFE_BUYER} import")
    assert np.allclose(
        np.asarray(solved_with.find_value("efficiency2"), dtype=float),
        np.asarray(first.values, dtype=float),
    )


def test_the_base_network_is_the_same_at_the_end_as_at_the_start(base: Network) -> None:
    before = Project.get(RUN_PROJECT).get_network_record(base.name).version.version_id

    _run_the_study(base)

    after = Project.get(RUN_PROJECT).get_network_record(base.name).version.version_id
    assert after == before


def test_a_second_run_gives_the_same_report(base: Network) -> None:
    first = _run_the_study(base)
    second = _run_the_study(base)

    assert second.get_step_output("results") == first.get_step_output("results")
