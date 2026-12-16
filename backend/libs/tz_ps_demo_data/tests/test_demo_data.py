from __future__ import annotations

import numpy
import pytest
from tz_ps_demo_data import (
    DEMO_PROJECT,
    DISPATCH_NETWORK,
    GENERATION_BUS,
    SHORT_OF_SUPPLY_NETWORK,
    build_demo_project,
)
from tz_ps_models import OBJECTIVE, FailureReason
from tz_ps_ports import SolverDependencies
from tz_ps_pypsa.models import Bus, Line, Load
from tz_ps_runner import JobStatus, SolverRegistry, SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor import Network, Project

_TIMEOUT_SECONDS = 120.0
# The wind gives 1,229 MWh at 10 EUR/MWh and the diesel the other 621 MWh at 100.
_DISPATCH_OBJECTIVE = 74390.0
# 1,850 MWh of demand, all of it from gas at 50 EUR/MWh.
_SHORT_OF_SUPPLY_OBJECTIVE = 92500.0
_FEASIBLE_GAS_MW = 110.0
_GAS_PRICE = 50.0
# Marie Byrd Land runs from 158 degrees west to 103 degrees 24 minutes west,
# south of the 60th parallel.
_MARIE_BYRD_LAND_WEST = -158.0
_MARIE_BYRD_LAND_EAST = -103.4
_MARIE_BYRD_LAND_NORTH = -60.0
_DEMO_BUS_COUNT = 4
_DEMO_LINE_COUNT = 4
# A ring gives every bus two lines.
_LINES_PER_BUS = 2
# A line that joins a bus to itself has one end, not two.
_LINE_END_COUNT = 2
_DEMO_HOUR_COUNT = 24
_DEMO_PEAK_LOAD_MW = 100.0
_DEMO_TROUGH_LOAD_MW = 55.0
_DEMO_PEAK_TIMESTEP = "2030-01-01T19:00"


@pytest.fixture
def demo_project() -> Project:
    demo = build_demo_project()
    project = Project.create(demo.name, demo.description)
    for network in demo.networks:
        project.save_network(network, title=f"Save the {network.name} network")
    return project


def test_the_demo_project_holds_both_networks(demo_project: Project) -> None:
    assert demo_project.name == DEMO_PROJECT
    records = demo_project.list_network_records()
    assert [record.key.name for record in records] == [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK]


@pytest.mark.parametrize("network", [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK])
def test_each_demo_network_validates(demo_project: Project, network: str) -> None:
    demo_project.get_network(network).model.validate_values()


@pytest.mark.parametrize("network", [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK])
def test_every_demo_bus_sits_in_marie_byrd_land(demo_project: Project, network: str) -> None:
    buses = [
        component
        for component in demo_project.get_network(network).model.components
        if isinstance(component, Bus)
    ]

    assert len(buses) == _DEMO_BUS_COUNT
    for bus in buses:
        assert bus.x is not None and _MARIE_BYRD_LAND_WEST < bus.x < _MARIE_BYRD_LAND_EAST
        assert bus.y is not None and bus.y < _MARIE_BYRD_LAND_NORTH


@pytest.mark.parametrize("network", [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK])
def test_the_demo_lines_join_the_buses_in_a_ring(demo_project: Project, network: str) -> None:
    components = demo_project.get_network(network).model.components
    lines = [component for component in components if isinstance(component, Line)]
    bus_names = {component.name for component in components if isinstance(component, Bus)}
    ends = [name for line in lines for name in (line.bus0, line.bus1)]
    pairs = {frozenset((line.bus0, line.bus1)) for line in lines}

    assert len(lines) == _DEMO_LINE_COUNT
    assert len(pairs) == _DEMO_LINE_COUNT
    assert all(len(pair) == _LINE_END_COUNT for pair in pairs)
    assert set(ends) == bus_names
    for bus_name in bus_names:
        assert ends.count(bus_name) == _LINES_PER_BUS


def _solve(network: Network, build_durable_runner: BuildDurableRunner) -> SolveRun:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.discover()
    run = network.solve(runner=build_durable_runner(solvers))
    run.runner.build_attempt_completion(run.run_id).future.result(timeout=_TIMEOUT_SECONDS)
    return run


def test_the_dispatch_network_solves_to_its_known_objective(
    demo_project: Project, build_durable_runner: BuildDurableRunner
) -> None:
    network = demo_project.get_network(DISPATCH_NETWORK)

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.get_result().attribute(OBJECTIVE) == pytest.approx(_DISPATCH_OBJECTIVE)


def test_the_short_of_supply_network_is_infeasible_as_it_is_built(
    demo_project: Project, build_durable_runner: BuildDurableRunner
) -> None:
    network = demo_project.get_network(SHORT_OF_SUPPLY_NETWORK)

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.FAILED
    outcome = run.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


def test_the_short_of_supply_network_solves_once_the_gas_is_raised(
    demo_project: Project, build_durable_runner: BuildDurableRunner
) -> None:
    network = demo_project.get_network(SHORT_OF_SUPPLY_NETWORK)
    network.add_or_replace_component(
        "Generator", "gas", bus=GENERATION_BUS, p_nom=_FEASIBLE_GAS_MW, marginal_cost=_GAS_PRICE
    )
    network.save(title="raise the gas")

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.get_result().attribute(OBJECTIVE) == pytest.approx(_SHORT_OF_SUPPLY_OBJECTIVE)


@pytest.mark.parametrize("network", [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK])
def test_each_demo_network_holds_one_hourly_day_of_demand(
    demo_project: Project, network: str
) -> None:
    model = demo_project.get_network(network).model
    loads = [component for component in model.components if isinstance(component, Load)]
    profile = loads[0].p_set
    assert isinstance(profile, numpy.ndarray)

    assert len(model.timesteps) == _DEMO_HOUR_COUNT
    assert model.timesteps[0] == "2030-01-01T00:00"
    assert model.timesteps[-1] == "2030-01-01T23:00"
    assert len(profile) == _DEMO_HOUR_COUNT
    assert max(profile) == _DEMO_PEAK_LOAD_MW
    assert min(profile) == _DEMO_TROUGH_LOAD_MW
    assert model.timesteps[list(profile).index(_DEMO_PEAK_LOAD_MW)] == _DEMO_PEAK_TIMESTEP
