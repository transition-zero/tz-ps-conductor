from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

import numpy as np
import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import CustomConstraint, NetworkRef
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import Output, Var, Workflow
from tz_ps_workflow.steps import (
    Scale,
    SolveResult,
    add_constraint,
    load,
    remove_constraint,
    save,
    solve,
    update_constraint,
)

from tests.steps.workflow_runs import WorkflowRunContext
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_PROJECT: Final = "Demo"
_NETWORK: Final = "wind"
_HOURS: Final = 24
_BUS: Final = "bus"
_LOAD_MW: Final = 100.0
_GENERATOR: Final = "Generator"
_GAS: Final = "gas"
_GAS_MW: Final = 150.0
_GAS_PRICE: Final = 60.0
_WIND: Final = "wind"
_WIND_COST: Final = 1000.0
_GAS_CAP: Final = "gas-cap"
_CAPPED_GAS: Final = 'sum(Generator[carrier="gas"].p) <= {bound:g}'

# Six hours from 0.2 to 0.8 in steps of 0.12, four times, so each MW of wind gives 12 MWh.
_WIND_PROFILE: Final = [0.2 + 0.12 * (hour % 6) for hour in range(_HOURS)]

_OBJECTIVE_TOLERANCE_EUR: Final = 0.01
_TOLERANCE_MW: Final = 1e-6


@dataclass
class WorkflowConstraintContext:
    solved_outside: Network | None = None


@pytest.fixture
def workflow_constraint_context() -> WorkflowConstraintContext:
    return WorkflowConstraintContext()


def _save_wind_network(*constraints: CustomConstraint) -> None:
    Project.create(_PROJECT)
    _build_wind_network(constraints).save(title="v1")


def _build_wind_network(constraints: tuple[CustomConstraint, ...]) -> Network:
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", _BUS)
    network.add_component("Load", "demand", bus=_BUS, p_set=_LOAD_MW)
    _add_gas(network)
    _add_wind(network)
    network.constraints = constraints
    return network


def _add_gas(network: Network) -> None:
    network.add_component(
        _GENERATOR, _GAS, bus=_BUS, carrier=_GAS, p_nom=_GAS_MW, marginal_cost=_GAS_PRICE
    )


def _add_wind(network: Network) -> None:
    network.add_component(
        _GENERATOR,
        _WIND,
        bus=_BUS,
        carrier=_WIND,
        p_nom_extendable=True,
        capital_cost=_WIND_COST,
        p_max_pu=_WIND_PROFILE,
    )


def _build_gas_cap(bound: float) -> CustomConstraint:
    return CustomConstraint(name=_GAS_CAP, expression=_CAPPED_GAS.format(bound=bound))


def _build_one_solve() -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
    )


def _build_cap_gas(bound: float) -> Workflow:
    return (
        Workflow("cap-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("cut", float, default=0.5)
        .add_step("load", load, Var("base"))
        .add_step(
            "add-cap", add_constraint, name=_GAS_CAP, expression=_CAPPED_GAS.format(bound=bound)
        )
        .add_step("halve", update_constraint, name=_GAS_CAP, bound=Scale(Var("cut")))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _build_uncap() -> Workflow:
    return (
        Workflow("uncap")
        .add_network_variable("base", framework="pypsa")
        .add_variable("constraint", str)
        .add_step("load", load, Var("base"))
        .add_step("uncap", remove_constraint, name=Var("constraint"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _run_to_end(context: WorkflowRunContext, workflow: Workflow, **values: Any) -> None:
    base = NetworkRef(project=_PROJECT, name=_NETWORK)
    run = workflow.run(project=_PROJECT, base=base, **values)
    context.run = get_finished_run(run, seconds=TIMEOUT_SECONDS)


def _get_workflow_solve(context: WorkflowRunContext) -> Network:
    assert context.run is not None, "no workflow ran"
    output = context.run.get_step_output("solve")
    assert isinstance(output, SolveResult), output
    return output.network


def _get_solved_outside(context: WorkflowConstraintContext) -> Network:
    assert context.solved_outside is not None, "the network was not solved outside a workflow"
    return context.solved_outside


def _get_saved_version() -> Network:
    return Project.get(_PROJECT).get_network(_NETWORK)


def _read_gas_dispatch(network: Network) -> np.ndarray:
    dispatch = network.get_component_handle(_GENERATOR, _GAS).find_value("p")
    assert isinstance(dispatch, np.ndarray), dispatch
    return dispatch


def _read_wind_mw(network: Network) -> object:
    return network.get_component_handle(_GENERATOR, _WIND).find_value("p_nom_opt")


def _calculate_gas_mwh(network: Network) -> float:
    return float(_read_gas_dispatch(network).sum())


@given(
    parsers.parse(
        'the wind network, which holds the custom constraint "gas-cap" with a bound of {bound:g}'
    )
)
def _(bound: float) -> None:
    _save_wind_network(_build_gas_cap(bound))


@given("the wind network with no custom constraint")
def _() -> None:
    _save_wind_network()


@when("the one-solve workflow solves the wind network to its end")
def _(workflow_run_context: WorkflowRunContext) -> None:
    _run_to_end(workflow_run_context, _build_one_solve())


@when("the wind network is solved outside a workflow")
def _(workflow_constraint_context: WorkflowConstraintContext) -> None:
    network = _get_saved_version()
    run = network.solve()
    wait_until(lambda: run.find_outcome() is not None, "the solve outside a workflow")
    workflow_constraint_context.solved_outside = network.get_results()


@when(
    parsers.parse(
        "the cap-gas workflow runs to its end, which adds "
        '"gas-cap" with a bound of {bound:g} and scales the bound by {cut:g}'
    )
)
def _(workflow_run_context: WorkflowRunContext, bound: float, cut: float) -> None:
    _run_to_end(workflow_run_context, _build_cap_gas(bound), cut=cut)


@when(parsers.parse('the uncap workflow runs to its end, which removes "{name}"'))
def _(workflow_run_context: WorkflowRunContext, name: str) -> None:
    _run_to_end(workflow_run_context, _build_uncap(), constraint=name)


@then(
    "the solve of the workflow gives the objective, the wind capacity and the hourly gas "
    "dispatch of the solve outside it"
)
def _(
    workflow_run_context: WorkflowRunContext,
    workflow_constraint_context: WorkflowConstraintContext,
) -> None:
    solved = _get_workflow_solve(workflow_run_context)
    solved_outside = _get_solved_outside(workflow_constraint_context)
    objectives = solved.objective, solved_outside.objective
    assert objectives[0] == pytest.approx(objectives[1], abs=_OBJECTIVE_TOLERANCE_EUR), objectives
    wind_mw = _read_wind_mw(solved), _read_wind_mw(solved_outside)
    assert wind_mw[0] == pytest.approx(wind_mw[1], abs=_TOLERANCE_MW), wind_mw
    gas = _read_gas_dispatch(solved), _read_gas_dispatch(solved_outside)
    assert gas[0] == pytest.approx(gas[1], abs=_TOLERANCE_MW), gas


@then(parsers.parse("the solve of the workflow gives {gas_mwh:g} MWh of gas"))
def _(workflow_run_context: WorkflowRunContext, gas_mwh: float) -> None:
    solved_mwh = _calculate_gas_mwh(_get_workflow_solve(workflow_run_context))
    assert solved_mwh == pytest.approx(gas_mwh, abs=_TOLERANCE_MW), solved_mwh


@then(
    parsers.parse(
        'the saved version of the wind network holds the custom constraint "gas-cap" with a '
        "bound of {bound:g}, as written"
    )
)
def _(bound: float) -> None:
    held = _get_saved_version().constraints
    assert held == (_build_gas_cap(bound),), held


@then("the saved version of the wind network holds no custom constraint")
def _() -> None:
    held = _get_saved_version().constraints
    assert held == (), held


@then(parsers.parse("the saved version of the wind network has {gas_mwh:g} MWh of gas"))
def _(gas_mwh: float) -> None:
    saved_mwh = _calculate_gas_mwh(_get_saved_version())
    assert saved_mwh == pytest.approx(gas_mwh, abs=_TOLERANCE_MW), saved_mwh
