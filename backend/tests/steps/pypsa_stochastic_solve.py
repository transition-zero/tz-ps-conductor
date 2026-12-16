from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pypsa
import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    FailureReason,
    MethodAvailability,
    NetworkKey,
    NetworkStatus,
    RunValueKind,
)
from tz_ps_runner import JobStatus, SolveRun

from tests.steps.network_dimensions import ScenariosContext, _build_scenarios, _network_of
from tests.support.held_values import normalise_held_value
from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_TIMESTEPS = ("t0", "t1", "t2", "t3")
_WEIGHTS = {"low": 0.4, "high": 0.6}
_GAS_LIMIT_CARRIER = "gas"
_FRAMEWORK = tz_ps_pypsa.PyPSAFramework()


@dataclass(frozen=True)
class _Edit:
    component_type: str
    name: str
    attribute: str
    value: float | list[float]
    key: str | None
    """The stochastic scenario the value is for, and None for the plain value."""


@dataclass
class StochasticSolveContext:
    edits: list[_Edit] = field(default_factory=list)
    gas_limit: tuple[str, float] | None = None
    run: SolveRun | None = None
    solved: Network | None = None
    reference: pypsa.Network | None = None


@pytest.fixture
def stochastic_solve_context() -> StochasticSolveContext:
    return StochasticSolveContext()


def _add_gas_price_system(add: Callable[..., Any]) -> None:
    add("Bus", "DE")
    add("Load", "demand", bus="DE", p_set=1.0)
    add(
        "Generator",
        "solar",
        bus="DE",
        p_nom_extendable=True,
        p_max_pu=[0.0, 0.5, 1.0, 0.2],
        capital_cost=10.0,
        marginal_cost=0.01,
    )
    add("Generator", "gas", bus="DE", p_nom_extendable=True, capital_cost=5.0, marginal_cost=60.0)


def _add_gas_limit(add: Callable[..., Any], name: str, limit: float) -> None:
    add("Carrier", _GAS_LIMIT_CARRIER, co2_emissions=1.0)
    add(
        "GlobalConstraint",
        name,
        type="primary_energy",
        carrier_attribute="co2_emissions",
        sense="<=",
        constant=limit,
    )


def _solve_reference(context: StochasticSolveContext) -> pypsa.Network:
    """The same network built in PyPSA itself, as a modeller would write it."""
    if context.reference is not None:
        return context.reference
    reference = pypsa.Network()
    reference.set_snapshots(list(_TIMESTEPS))
    _add_gas_price_system(reference.add)
    if context.gas_limit is not None:
        _add_gas_limit(reference.add, *context.gas_limit)
        reference.generators.loc["gas", "carrier"] = _GAS_LIMIT_CARRIER
    for edit in context.edits:
        if edit.key is None:
            reference.components[edit.component_type].static.loc[edit.name, edit.attribute] = (
                edit.value
            )
    reference.set_scenarios(_WEIGHTS)
    for edit in context.edits:
        if edit.key is not None:
            _set_in_one_scenario(reference, edit, edit.key)
    reference.optimize(
        solver_name="highs",
        io_api="direct",
        set_names=False,
        include_objective_constant=False,
        assign_all_duals=context.gas_limit is None,
    )
    context.reference = reference
    return reference


def _set_in_one_scenario(reference: pypsa.Network, edit: _Edit, key: str) -> None:
    held = reference.components[edit.component_type]
    table = held.dynamic.get(edit.attribute)
    if table is not None and (isinstance(edit.value, list) or (key, edit.name) in table.columns):
        for label in _WEIGHTS:
            if (label, edit.name) not in table.columns:
                table[(label, edit.name)] = held.static.at[(label, edit.name), edit.attribute]
        table[(key, edit.name)] = edit.value
    else:
        held.static.loc[(key, edit.name), edit.attribute] = edit.value


def _solved_of(context: StochasticSolveContext) -> Network:
    assert context.solved is not None, context.run and context.run.find_outcome()
    return context.solved


def _run_of(context: StochasticSolveContext) -> SolveRun:
    assert context.run is not None
    return context.run


def _solve(context: StochasticSolveContext, network: Network, **arguments: Any) -> None:
    run = network.solve(**arguments)
    wait_until(lambda: run.find_outcome() is not None, "the solve's outcome")
    context.run = run
    context.solved = network.get_results() if run.get_status() is JobStatus.SUCCEEDED else None


def _read_solved(context: StochasticSolveContext, component_type: str, name: str) -> Any:
    component = _solved_of(context).find_component(component_type, name)
    assert component is not None
    return component


def _list_result_names(network: Network) -> list[tuple[str, str]]:
    return [
        (component.component_type, parameter.attribute)
        for component in network.components
        for parameter in component.parameters
        if _FRAMEWORK.get_component_type(component.component_type).is_output_attribute(
            parameter.attribute
        )
    ]


@given(parsers.parse('the gas price network "{name}" with its stochastic scenarios'))
def stochastic_given_the_gas_price_network(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    name: str,
) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = scenarios_context.project_name
    network.set_timesteps(_TIMESTEPS)
    _add_gas_price_system(network.add_component)
    network.dimensions = _build_scenarios(
        low=("Low gas price", _WEIGHTS["low"]), high=("High gas price", _WEIGHTS["high"])
    )
    network.get_component_handle("Generator", "gas").set_member(
        "marginal_cost", 100.0, scenario="high"
    )
    scenarios_context.network = network
    stochastic_solve_context.edits.append(_Edit("Generator", "gas", "marginal_cost", 100.0, "high"))


@given(
    parsers.re(
        r'(?:in "(?P<key>\w+)" )?the gas price (?P<component_type>\w+) "(?P<name>[^"]+)" has an? '
        r"(?P<attribute>\w+) of (?P<value>.+)$"
    )
)
def stochastic_given_a_value(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    key: str | None,
    component_type: str,
    name: str,
    attribute: str,
    value: str,
) -> None:
    held = eval(value)  # noqa: S307 - text from the feature file
    handle = _network_of(scenarios_context).get_component_handle(component_type, name)
    if key is None:
        handle.set(**{attribute: held})
    else:
        handle.set_member(attribute, held, scenario=key)
    stochastic_solve_context.edits.append(_Edit(component_type, name, attribute, held, key))


@given(
    parsers.parse(
        "the gas price network limits its gas energy to {limit:g} MWh with the "
        'GlobalConstraint "{name}"'
    )
)
def stochastic_given_a_gas_limit(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    limit: float,
    name: str,
) -> None:
    network = _network_of(scenarios_context)
    _add_gas_limit(network.add_component, name, limit)
    network.get_component_handle("Generator", "gas").set(carrier=_GAS_LIMIT_CARRIER)
    stochastic_solve_context.gas_limit = (name, limit)


@given("the scenarios network is solved")
@when("the scenarios network is solved")
def stochastic_when_solved(
    scenarios_context: ScenariosContext, stochastic_solve_context: StochasticSolveContext
) -> None:
    _solve(stochastic_solve_context, _network_of(scenarios_context))


@when("the solved network is solved again")
def stochastic_when_solved_again(stochastic_solve_context: StochasticSolveContext) -> None:
    _solve(stochastic_solve_context, _solved_of(stochastic_solve_context))


@when(parsers.parse("the scenarios network is solved with {option} ticked"))
def stochastic_when_solved_with_a_fix(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    option: str,
) -> None:
    _solve(stochastic_solve_context, _network_of(scenarios_context), params={option: True})


@then(parsers.parse("the stochastic solve succeeds with an objective of {objective:g}"))
def stochastic_then_the_objective(
    stochastic_solve_context: StochasticSolveContext, objective: float
) -> None:
    assert _solved_of(stochastic_solve_context).objective == pytest.approx(objective, rel=1e-9)


@then("the stochastic solve succeeds with PyPSA's objective")
def stochastic_then_pypsas_objective(stochastic_solve_context: StochasticSolveContext) -> None:
    reference = _solve_reference(stochastic_solve_context)
    assert _solved_of(stochastic_solve_context).objective == pytest.approx(
        reference.objective, rel=1e-6
    )


@then("every capacity, dispatch and bus price is PyPSA's in each stochastic scenario")
def stochastic_then_the_results_are_pypsas(
    stochastic_solve_context: StochasticSolveContext,
) -> None:
    reference = _solve_reference(stochastic_solve_context)
    for key in _WEIGHTS:
        for name in ("solar", "gas"):
            generator = _read_solved(stochastic_solve_context, "Generator", name)
            assert generator.find_value(f"p_nom_opt[scenario={key}]") == pytest.approx(
                reference.generators.p_nom_opt[(key, name)], rel=1e-6, abs=1e-6
            ), (key, name)
            np.testing.assert_allclose(
                generator.find_value(f"p[scenario={key}]"),
                reference.generators_t.p[(key, name)].to_numpy(),
                rtol=1e-6,
                atol=1e-6,
                err_msg=f"{name} in {key}",
            )
        bus = _read_solved(stochastic_solve_context, "Bus", "DE")
        np.testing.assert_allclose(
            bus.find_value(f"marginal_price[scenario={key}]"),
            reference.buses_t.marginal_price[(key, "DE")].to_numpy(),
            rtol=1e-6,
            atol=1e-6,
            err_msg=f"the bus price in {key}",
        )


@then(
    parsers.re(
        r'the solved (?P<component_type>\w+) "(?P<name>[^"]+)" reads (?P<attribute>\S+) '
        r"as (?P<expected>.+)$"
    )
)
def stochastic_then_a_solved_component_reads(
    stochastic_solve_context: StochasticSolveContext,
    component_type: str,
    name: str,
    attribute: str,
    expected: str,
) -> None:
    component = _read_solved(stochastic_solve_context, component_type, name)
    value = component.find_value(attribute)
    if value is None and "[" not in attribute:
        value = component.metadata.get(attribute)
    wanted = eval(expected)  # noqa: S307 - text from the feature file
    held = normalise_held_value(value)
    if wanted is None:
        assert held is None
    else:
        assert held == pytest.approx(wanted, rel=1e-6, abs=1e-6)


@then(
    parsers.parse(
        'the dispatch of {component_type} "{name}" differs between "{first}" and "{second}"'
    )
)
def stochastic_then_the_dispatch_differs(
    stochastic_solve_context: StochasticSolveContext,
    component_type: str,
    name: str,
    first: str,
    second: str,
) -> None:
    component = _read_solved(stochastic_solve_context, component_type, name)
    one = component.find_value(f"p[scenario={first}]")
    other = component.find_value(f"p[scenario={second}]")
    assert not np.allclose(one, other), (one, other)


@then(parsers.parse('every result of the solved network is a member of "{first}" or "{second}"'))
def stochastic_then_every_result_is_a_member(
    stochastic_solve_context: StochasticSolveContext, first: str, second: str
) -> None:
    names = _list_result_names(_solved_of(stochastic_solve_context))
    families = {(component_type, name.split("[")[0]) for component_type, name in names}
    assert ("Generator", "p_nom_opt") in families
    assert ("Generator", "p") in families
    assert ("Bus", "marginal_price") in families
    wanted = {
        (component_type, f"{family}[scenario={key}]")
        for component_type, family in families
        for key in (first, second)
    }
    assert set(names) == wanted


@then("the solved network holds no measures")
def stochastic_then_no_measures(
    scenarios_context: ScenariosContext, stochastic_solve_context: StochasticSolveContext
) -> None:
    solved = _solved_of(stochastic_solve_context)
    key = NetworkKey(project=scenarios_context.project_name, name=solved.name)
    held = get_warehouse().networks.list_run_value_names(key, version_id=solved.version)
    assert [name for name in held if name.kind is RunValueKind.MEASURE] == []


@then("the solved network reports no result of a global constraint")
def stochastic_then_no_global_constraint_result(
    stochastic_solve_context: StochasticSolveContext,
) -> None:
    metadata = _solved_of(stochastic_solve_context).model.metadata
    assert [key for key in metadata if key.startswith("global:")] == []


@then(
    parsers.parse(
        'the solved {component_type} "{name}" holds a {attribute} for each stochastic scenario'
    )
)
def stochastic_then_a_member_for_each(
    stochastic_solve_context: StochasticSolveContext,
    component_type: str,
    name: str,
    attribute: str,
) -> None:
    component = _read_solved(stochastic_solve_context, component_type, name)
    for key in _WEIGHTS:
        assert component.find_value(f"{attribute}[scenario={key}]") is not None, key


@then(parsers.parse('the stochastic solve fails as invalid, saying "{text}"'))
def stochastic_then_the_solve_fails(
    stochastic_solve_context: StochasticSolveContext, text: str
) -> None:
    outcome = _run_of(stochastic_solve_context).find_outcome()
    assert outcome is not None
    assert outcome.status is JobStatus.FAILED, outcome
    assert outcome.failure_reason is FailureReason.INVALID, outcome
    assert text in (outcome.detail or ""), outcome.detail


@then("the stored network keeps no results")
def stochastic_then_no_results(scenarios_context: ScenariosContext) -> None:
    stored = Project.get(scenarios_context.project_name).get_network("n")
    assert stored.model.status is not NetworkStatus.SUCCEEDED
    assert _list_result_names(stored) == []


@then(parsers.parse('the stochastic run warns "{warning}"'))
def stochastic_then_the_run_warns(
    stochastic_solve_context: StochasticSolveContext, warning: str
) -> None:
    run = _run_of(stochastic_solve_context)
    assert [held.type for held in run.runner.get_run(run.run_id).warnings] == [warning]


@then("the stochastic run carries no warning")
def stochastic_then_the_run_carries_no_warning(
    stochastic_solve_context: StochasticSolveContext,
) -> None:
    run = _run_of(stochastic_solve_context)
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    assert run.runner.get_run(run.run_id).warnings == ()


def _availability_of(context: ScenariosContext, method: str) -> MethodAvailability:
    assert not context.errors, context.errors
    listed = context.result
    assert isinstance(listed, list)
    found: MethodAvailability = next(held for held in listed if held.method == method)
    return found


@then(parsers.parse('method "{method}" cannot run, for the reason "{reason}"'))
def stochastic_then_the_method_cannot_run(
    scenarios_context: ScenariosContext, method: str, reason: str
) -> None:
    availability = _availability_of(scenarios_context, method)
    assert availability.reason is not None
    assert availability.reason.name == reason
    assert "stochastic scenarios" in availability.detail


@then(parsers.parse('method "{method}" can run on the scenarios network'))
def stochastic_then_the_method_can_run(scenarios_context: ScenariosContext, method: str) -> None:
    assert _availability_of(scenarios_context, method).is_available


@then(parsers.parse('method "{method}" warns "{warning}", saying "{detail}"'))
def stochastic_then_the_method_warns(
    scenarios_context: ScenariosContext, method: str, warning: str, detail: str
) -> None:
    (held,) = _availability_of(scenarios_context, method).warnings
    assert held.type == warning
    assert detail in held.detail, held.detail


@then(parsers.parse('no detail of a warning of method "{method}" says scenario without stochastic'))
def stochastic_then_no_warning_says_scenario_alone(
    scenarios_context: ScenariosContext, method: str
) -> None:
    for held in _availability_of(scenarios_context, method).warnings:
        assert re.findall(r"(?<!stochastic )scenario", held.detail) == [], held.detail


@then(parsers.parse('method "{method}" carries no warning on the scenarios network'))
def stochastic_then_the_method_carries_no_warning(
    scenarios_context: ScenariosContext, method: str
) -> None:
    assert _availability_of(scenarios_context, method).warnings == ()
