"""The hourly supply study for one target, run through the engine, against the reference loop.

This is the proving workflow of milestone 6 without its branches: one supply target, a loop
of a fixed number of passes, and the report of one consumer. Milestone 3 adds the branches
that make one run cover several targets.

The run goes through the real path: the durable runtime, the runner and the PyPSA solver,
so the certificate bus of ``add_consumer`` and the hourly ``efficiency2`` that
``set_import_share`` writes both cross the solver's own writer.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pypsa
import pytest
from tz_ps_models import WorkflowRunStatus
from tz_ps_testing.reference_loop import calculate_grid_supply
from tz_ps_testing.supply_study import (
    STUDY_CONSUMER,
    STUDY_CONSUMER_LOAD_MW,
    STUDY_HOURS,
    STUDY_NODE,
    STUDY_TARGET,
    SUPPLY_COUNTED_CARRIERS,
    SUPPLY_OTHER_CARRIERS,
    build_two_zone_network,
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
from tz_ps_workflow_supply.steps import (
    Technology,
    add_consumer,
    calculate_consumer_results,
    calculate_import_share,
    set_import_share,
)

from tz_ps_conductor import Network, Project

RUN_PROJECT_NAME = RUN_PROJECT
PASSES = 2
_CONTRACTED = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]
_COUNTED = list(SUPPLY_COUNTED_CARRIERS)
_OTHER = list(SUPPLY_OTHER_CARRIERS)
_REPORT_TOLERANCE = 0.01
# The battery takes what the wind and solar split leaves it, so the degeneracy below
# reaches it amplified. Measured spread between the two implementations: about 3.5%.
_STORE_TOLERANCE = 0.05
_RUN_SECONDS = 600.0


@dataclass(frozen=True)
class ReferenceRun:
    network: pypsa.Network
    objective: float
    base_objective: float


def build_supply_workflow() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(PassNumber() >= Var("passes"), value=Output("solve").network)
        .add_step(
            "share",
            calculate_import_share,
            Output("solve").network,
            node=STUDY_NODE,
            consumer=STUDY_CONSUMER,
            counted_carriers=_COUNTED,
            other_carriers=_OTHER,
        )
        .add_step(
            "set-share",
            set_import_share,
            LoopInput(),
            consumer=STUDY_CONSUMER,
            share=Output("share"),
        )
    )
    return (
        Workflow("hourly-supply")
        .add_network_variable("base", framework="pypsa")
        .add_variable("passes", int, default=PASSES)
        .add_variable("consumer_load_mw", float, default=STUDY_CONSUMER_LOAD_MW)
        .add_step("load", load, Var("base"))
        .add_step("base-solve", solve)
        .add_step(
            "add-consumer",
            add_consumer,
            Output("base-solve").network,
            node=STUDY_NODE,
            consumer=STUDY_CONSUMER,
            load_mw=Var("consumer_load_mw"),
            target=STUDY_TARGET,
            technologies=_CONTRACTED,
        )
        .add_loop_until("supply-loop", max_passes=Var("passes"), body=body)
        .add_step(
            "results",
            calculate_consumer_results,
            Output("supply-loop"),
            base_objective=Output("base-solve").objective,
            consumer=STUDY_CONSUMER,
        )
    )


@pytest.fixture
def base(run_project: Project) -> Network:
    net = build_two_zone_network()
    net.project_name = RUN_PROJECT
    net.save(title="v1")
    return Project.get(RUN_PROJECT).get_network(net.name)


def _run_the_study(base: Network) -> WorkflowRun:
    run = build_supply_workflow().run(project=RUN_PROJECT, base=base, passes=PASSES)
    return get_finished_run(run, seconds=_RUN_SECONDS)


def _solve_in_plain_pypsa(net: Network) -> pypsa.Network:
    """Solve through PyPSA directly, with the network's own custom constraints applied the
    way the solver applies them. Without them the model is under-constrained and its
    objective is lower than the engine's."""
    from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
    from tz_ps_solver_pypsa._custom_constraints import add_compiled_constraints, compile_constraints

    model = net.model
    built = build_pypsa_network(model)
    compiled = compile_constraints(model, model.constraints)
    built.optimize(
        solver_name="highs",
        extra_functionality=lambda n, s: add_compiled_constraints(n, s, compiled),
    )
    return built


def _build_the_consumer(net: Network) -> Network:
    return add_consumer(
        net,
        node=STUDY_NODE,
        consumer=STUDY_CONSUMER,
        load_mw=STUDY_CONSUMER_LOAD_MW,
        target=STUDY_TARGET,
        technologies=_CONTRACTED,
    )


def _solve_the_reference() -> ReferenceRun:
    """The same loop, run by hand.

    Each pass solves, reads the share of each hour, writes it into a network built again
    from the start, and solves that. The engine does the same through its graph of steps,
    so the two agreeing is what shows the engine carries a pass's measurement into the
    pass after it.
    """
    base_objective = _solve_the_base()
    labels = tuple(build_two_zone_network().timesteps)
    share = HourlySeries(timesteps=labels, values=tuple([0.0] * STUDY_HOURS))
    solved = _solve_in_plain_pypsa(_build_the_consumer(build_two_zone_network()))
    for _ in range(PASSES):
        net = _build_the_consumer(build_two_zone_network())
        net = set_import_share(net, consumer=STUDY_CONSUMER, share=share)
        solved = _solve_in_plain_pypsa(net)
        measured = calculate_grid_supply(
            solved,
            name=STUDY_CONSUMER,
            node=STUDY_NODE,
            counted_techs=_COUNTED,
            others=_OTHER,
        )
        share = HourlySeries(
            timesteps=labels,
            values=tuple(float(value) for value in np.nan_to_num(measured.to_numpy(), nan=0.0)),
        )
    return ReferenceRun(solved, float(solved.objective or 0.0), base_objective)


def _solve_the_first_pass() -> float:
    """Pass 1 alone: the consumer added, and none of the grid import counted."""
    solved = _solve_in_plain_pypsa(_build_the_consumer(build_two_zone_network()))
    return float(solved.objective or 0.0)


def _solve_the_base() -> float:
    from tz_ps_files_pypsa.pypsa_network import build_pypsa_network

    network = build_pypsa_network(build_two_zone_network().model)
    network.optimize(solver_name="highs")
    return float(network.objective or 0.0)


def _read_reference_results(reference: ReferenceRun) -> dict[str, float]:
    network = reference.network
    demand = STUDY_CONSUMER_LOAD_MW * STUDY_HOURS
    return {
        "onwind_mw": float(network.generators.at[f"{STUDY_CONSUMER} onwind", "p_nom_opt"]),
        "solar_mw": float(network.generators.at[f"{STUDY_CONSUMER} solar", "p_nom_opt"]),
        "battery_mwh": float(network.stores.at[f"{STUDY_CONSUMER} battery", "e_nom_opt"]),
        "premium_eur_per_mwh": (reference.objective - reference.base_objective) / demand,
    }


def test_the_study_runs_every_pass_of_its_loop(base: Network) -> None:
    run = _run_the_study(base)

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, run.get_status()
    keys = [record.step_key for record in run.list_step_statuses()]
    assert "supply-loop/1/share" in keys
    assert f"supply-loop/{PASSES}/solve" in keys


def test_the_last_pass_stops_after_its_solve(base: Network) -> None:
    """The loop gives the solved network, so the report reads a solve and not a network
    that a later step changed."""
    run = _run_the_study(base)

    nodes = {node.step_key: node.status for node in run.list_node_statuses()}
    assert nodes[f"supply-loop/{PASSES}/solve"] is NodeStatus.SUCCEEDED
    assert nodes[f"supply-loop/{PASSES}/share"] is NodeStatus.SKIPPED
    assert nodes[f"supply-loop/{PASSES}/set-share"] is NodeStatus.SKIPPED


def test_the_first_pass_is_equal_to_the_reference(base: Network) -> None:
    """Pass 1 solves the same model as pass 1 of the loop run by hand, both counting none
    of the grid import, so their objectives agree to the solver's own tolerance."""
    run = _run_the_study(base)

    first = run.get_step_output("supply-loop/1/solve")

    assert isinstance(first, SolveResult) and first.objective is not None
    assert first.objective == pytest.approx(_solve_the_first_pass(), rel=1e-9)


def test_the_report_is_equal_to_the_reference(base: Network) -> None:
    """Within the tolerance this study's own degeneracy allows.

    Both reach the same objective at a different optimal dispatch. The LP has several:
    the consumer's wind and the node's wind carry the same cost and the same profile,
    because the consumer's copy takes the node's, so swapping their output is free.
    The share is read from the dispatch, so the share that pass 2 starts from differs by
    up to about 0.18 in an hour, and the reported numbers differ with it.

    The objective and the premium are determinate and hold to 1%. The battery takes what
    the wind and solar split leaves it, so it carries the degeneracy amplified and holds
    to 5%. Asserting one tolerance over all four would either fail on the battery or
    claim less than is true of the premium.
    """
    run = _run_the_study(base)
    reference = _read_reference_results(_solve_the_reference())

    results = run.get_step_output("results")

    assert isinstance(results, dict)
    for key in ("onwind_mw", "solar_mw", "premium_eur_per_mwh"):
        assert results[key] == pytest.approx(reference[key], rel=_REPORT_TOLERANCE), key
    assert results["battery_mwh"] == pytest.approx(reference["battery_mwh"], rel=_STORE_TOLERANCE)


def test_the_share_of_each_pass_reaches_the_pass_after_it(base: Network) -> None:
    """Pass 1 counts none of the grid import, as the loop run by hand does, and pass 2
    solves with the share that pass 1 measured.

    The share reaches the solve as the import link's ``efficiency2``, so that is what the
    last pass's network must carry. Asserting the types alone would hold even with
    ``set-share`` dropped from the loop, and then the test would not watch what it names.
    """
    run = _run_the_study(base)

    first = run.get_step_output("supply-loop/1/share")
    last = run.get_step_output(f"supply-loop/{PASSES}/solve")

    assert isinstance(first, HourlySeries)
    assert any(value > 0.0 for value in first.values)
    assert isinstance(last, SolveResult)
    solved_with = last.network.get_component_handle("Link", f"{STUDY_CONSUMER} import")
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
