"""PyPSA's Optimise fixes its own optimal capacities or dispatch when a run ticks it, and
writes one version holding the results and the fixed inputs, through the real solver."""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    RESULTS_RUN_ID,
    ComponentKey,
    NetworkStatus,
    Run,
    RunValuesQuery,
)
from tz_ps_pypsa.methods import PF
from tz_ps_runner import JobStatus, SolveRun

from tests.support.solved_values import values_of
from tests.support.waits import wait_until
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

FIX_CAPACITIES = "fix_optimal_capacities"

FIX_DISPATCH = "fix_optimal_dispatch"


@pytest.fixture
def network() -> Network:
    """Wind is extendable and cheaper than gas, which cannot meet the load alone, so the
    solve builds wind and dispatches both. The cable loses a tenth of what it carries to the
    far load, so its p_set must be its flow at b0, not at b1. The backup never runs; it is
    b1's slack in a power flow."""
    network = Network(name="baseline", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Bus", "b1")
    network.add_component("Load", "demand", bus="b0", p_set=60.0)
    network.add_component("Load", "far", bus="b1", p_set=18.0)
    network.add_component("Generator", "gas", bus="b0", p_nom=50.0, marginal_cost=50.0)
    network.add_component(
        "Generator",
        "wind",
        bus="b0",
        p_nom_extendable=True,
        capital_cost=10.0,
        p_max_pu=[0.3, 0.6],
    )
    network.add_component("Generator", "backup", bus="b1", p_nom=100.0, marginal_cost=1000.0)
    network.add_component("Link", "cable", bus0="b0", bus1="b1", p_nom=50.0, efficiency=0.9)
    network.add_component(
        "Store", "battery", bus="b0", e_nom_extendable=True, e_cyclic=True, capital_cost=1.0
    )
    Project.create("acme").save_network(network, title="v1")
    return network


def _settled(job: SolveRun) -> Run:
    wait_until(lambda: job.find_outcome() is not None)
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    return job.runner.get_run(job.run_id)


def _solve(network: Network, **ticks: bool) -> tuple[Run, Network]:
    run = _settled(network.solve(params=ticks))
    assert run.output_version_id is not None
    written = Project.get("acme").get_network(network.name, version_id=run.output_version_id)
    return run, written


def _read_values(network: Network, component_type: str, name: str, attribute: str) -> list[float]:
    """A constant set when the component was added is held as one of its attributes, and
    one a fix wrote as a parameter."""
    component = network.model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    if attribute in component.metadata:
        return [float(component.metadata[attribute])]
    return values_of(component.parameters, attribute)


def _read_title(network: Network, run: Run) -> str:
    assert run.output_version_id is not None
    record = Project.get("acme").get_network_record(network.name, version_id=run.output_version_id)
    return record.version.title


@pytest.mark.usefixtures("warehouse_kind")
def test_a_ticked_capacities_fix_writes_the_optimum_as_a_fixed_capacity_beside_the_results(
    network: Network,
) -> None:
    # Act
    run, written = _solve(network, fix_optimal_capacities=True)

    # Assert
    assert _read_values(written, "Generator", "wind", "p_nom") == _read_values(
        written, "Generator", "wind", "p_nom_opt"
    )
    assert _read_values(written, "Generator", "wind", "p_nom") != [0.0]
    assert _read_values(written, "Generator", "wind", "p_nom_extendable") == [0.0]
    assert _read_values(written, "Generator", "gas", "p_nom") == [50.0]
    assert _read_values(written, "Store", "battery", "e_nom") == _read_values(
        written, "Store", "battery", "e_nom_opt"
    )
    assert _read_values(written, "Store", "battery", "e_nom_extendable") == [0.0]
    assert written.model.status is NetworkStatus.SUCCEEDED
    assert written.model.metadata[RESULTS_RUN_ID] == run.run_id
    assert written.has_results()


def test_a_ticked_run_s_version_is_titled_with_the_fixes_it_applied(network: Network) -> None:
    # Act
    run, _ = _solve(network, fix_optimal_capacities=True, fix_optimal_dispatch=True)

    # Assert
    assert _read_title(network, run) == "Optimize run of v1, capacities and dispatch fixed"


def test_a_ticked_capacities_fix_measures_the_fixed_capacity_as_installed(
    network: Network,
) -> None:
    # Act
    run, written = _solve(network, fix_optimal_capacities=True)

    # Assert
    assert run.output_version_id is not None
    table = Project.get("acme").read_run_values(
        network.name,
        RunValuesQuery(names=frozenset({"installed_capacity"})),
        version_id=run.output_version_id,
    )
    installed = {group.group: group.total for group in table.groups}
    assert installed[("Generator", "wind")] == pytest.approx(
        _read_values(written, "Generator", "wind", "p_nom_opt")[0]
    )


def test_a_capacities_fix_with_nothing_extendable_writes_no_inputs_and_reads_as_not_fixed() -> None:
    # Arrange
    network = Network(name="fixed", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "demand", bus="b0", p_set=60.0)
    network.add_component("Generator", "gas", bus="b0", p_nom=100.0, marginal_cost=50.0)
    Project.create("acme").save_network(network, title="v1")

    # Act
    run, written = _solve(network, fix_optimal_capacities=True)

    # Assert
    assert _read_title(network, run) == "Optimize run of v1"
    gas = written.model.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert gas is not None
    assert "p_nom_extendable" not in {parameter.attribute for parameter in gas.parameters}
    assert written.has_results()


@pytest.mark.usefixtures("warehouse_kind")
def test_a_ticked_dispatch_fix_writes_each_set_point_from_the_dispatch_beside_the_results(
    network: Network,
) -> None:
    # Act
    run, written = _solve(network, fix_optimal_dispatch=True)

    # Assert
    assert _read_values(written, "Generator", "gas", "p_set") == _read_values(
        written, "Generator", "gas", "p"
    )
    assert _read_values(written, "Generator", "wind", "p_set") == _read_values(
        written, "Generator", "wind", "p"
    )
    assert _read_values(written, "Generator", "wind", "p_nom_extendable") == [1.0]
    assert _read_values(written, "Link", "cable", "p_set") == _read_values(
        written, "Link", "cable", "p0"
    )
    assert _read_values(written, "Link", "cable", "p0") == pytest.approx([20.0, 20.0])
    assert written.model.metadata[RESULTS_RUN_ID] == run.run_id


def _list_held_series(network: Network, component_type: str, name: str) -> set[str]:
    component = network.model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    return {parameter.attribute for parameter in component.parameters}


def test_a_dispatch_fix_leaves_a_set_point_it_did_not_change_as_it_was(network: Network) -> None:
    # Act
    _, written = _solve(network, fix_optimal_dispatch=True)

    # Assert
    assert "p_set" not in _list_held_series(written, "Load", "demand")
    assert _read_values(written, "Load", "demand", "p_set") == [60.0]


def test_a_dispatch_fix_that_changes_no_set_point_reads_as_not_fixed(network: Network) -> None:
    # Arrange
    _, fixed = _solve(network, fix_optimal_dispatch=True)

    # Act
    run, written = _solve(fixed, fix_optimal_dispatch=True)

    # Assert
    assert _read_title(network, run) == "Optimize run of v2"
    assert _read_values(written, "Generator", "gas", "p_set") == _read_values(
        fixed, "Generator", "gas", "p_set"
    )


def test_a_capacities_fix_that_only_ends_an_extension_reads_as_fixed() -> None:
    """The solve builds none of the extendable wind, so its capacity stays 0 and only its
    flag changes."""
    # Arrange
    network = Network(name="idle", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "demand", bus="b0", p_set=60.0)
    network.add_component("Generator", "gas", bus="b0", p_nom=100.0, marginal_cost=50.0)
    network.add_component(
        "Generator", "wind", bus="b0", p_nom_extendable=True, capital_cost=1e6, p_max_pu=0.5
    )
    Project.create("acme").save_network(network, title="v1")

    # Act
    run, written = _solve(network, fix_optimal_capacities=True)

    # Assert
    assert _read_title(network, run) == "Optimize run of v1, capacities fixed"
    assert _read_values(written, "Generator", "wind", "p_nom_opt") == [0.0]
    assert _read_values(written, "Generator", "wind", "p_nom_extendable") == [0.0]


def _build_network_with_inactive_assets() -> Network:
    """The spare is extendable and the mothballed unit holds a set point, but neither is
    active, so the solve gives neither a result."""
    network = Network(name="fleet", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "demand", bus="b0", p_set=60.0)
    network.add_component(
        "Generator", "wind", bus="b0", p_nom_extendable=True, capital_cost=10.0, p_max_pu=0.5
    )
    network.add_component("Generator", "gas", bus="b0", p_nom=50.0, marginal_cost=50.0)
    network.add_component(
        "Generator", "spare", bus="b0", p_nom_extendable=True, capital_cost=1.0, active=False
    )
    network.add_component("Generator", "mothballed", bus="b0", p_nom=20.0, p_set=5.0, active=False)
    Project.create("acme").save_network(network, title="v1")
    return network


def _fix_on_their_own(solved: Network) -> tuple[Network, Network]:
    """Each fix method on the solved version, because the version a fix writes holds no
    results for another to read."""
    written = []
    for fix in (FIX_CAPACITIES, FIX_DISPATCH):
        run = _settled(solved.solve(method=fix))
        assert run.output_version_id is not None
        written.append(Project.get("acme").get_network("fleet", version_id=run.output_version_id))
    return written[0], written[1]


@pytest.mark.parametrize("method", ["tick", "standalone"])
def test_a_fix_leaves_an_inactive_asset_s_flag_and_set_point_as_they_were(method: str) -> None:
    # Arrange
    network = _build_network_with_inactive_assets()

    # Act
    if method == "tick":
        _, written = _solve(network, fix_optimal_capacities=True, fix_optimal_dispatch=True)
        capacities, dispatch = written, written
    else:
        _, solved = _solve(network)
        capacities, dispatch = _fix_on_their_own(solved)

    # Assert
    assert _read_values(capacities, "Generator", "wind", "p_nom_extendable") == [0.0]
    assert _read_values(capacities, "Generator", "spare", "p_nom_extendable") == [1.0]
    assert "p_set" in _list_held_series(dispatch, "Generator", "gas")
    assert "p_set" not in _list_held_series(dispatch, "Generator", "mothballed")
    assert _read_values(dispatch, "Generator", "mothballed", "p_set") == [5.0]


def test_a_power_flow_on_the_version_a_ticked_dispatch_fix_wrote_keeps_the_dispatch(
    network: Network,
) -> None:
    # Arrange
    _, written = _solve(network, fix_optimal_dispatch=True)

    # Act
    run = _settled(written.solve(method=PF))

    # Assert
    assert run.output_version_id is not None
    flowed = Project.get("acme").get_network(network.name, version_id=run.output_version_id)
    for generator in ("gas", "wind"):
        assert _read_values(flowed, "Generator", generator, "p") == pytest.approx(
            _read_values(written, "Generator", generator, "p")
        )
    assert _read_values(flowed, "Link", "cable", "p0") == pytest.approx(
        _read_values(written, "Link", "cable", "p0")
    )


def _build_process_network() -> Network:
    """The plant burns two units of gas for each unit of power, so its ``rate0`` is -2 and
    its port flows differ from its activity. The backup never runs; it is the power bus's
    slack in a power flow."""
    network = Network(name="plant", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "gas")
    network.add_component("Bus", "power")
    network.add_component("Generator", "well", bus="gas", p_nom=500.0, marginal_cost=10.0)
    network.add_component("Generator", "backup", bus="power", p_nom=500.0, marginal_cost=1000.0)
    network.add_component("Load", "demand", bus="power", p_set=[60.0, 40.0])
    network.add_component(
        "Process", "turbine", bus0="gas", bus1="power", rate0=-2.0, rate1=1.0, p_nom=100.0
    )
    Project.create("acme").save_network(network, title="v1")
    return network


@pytest.mark.parametrize("method", ["tick", FIX_DISPATCH])
def test_a_dispatch_fix_sets_a_process_s_set_point_to_its_solved_activity(method: str) -> None:
    # Arrange
    network = _build_process_network()
    _, solved = _solve(network)

    # Act
    if method == "tick":
        _, written = _solve(network, fix_optimal_dispatch=True)
    else:
        run = _settled(solved.solve(method=FIX_DISPATCH))
        assert run.output_version_id is not None
        written = Project.get("acme").get_network("plant", version_id=run.output_version_id)

    # Assert
    activity = _read_values(solved, "Process", "turbine", "p")
    assert activity == pytest.approx([60.0, 40.0])
    assert _read_values(written, "Process", "turbine", "p_set") == pytest.approx(activity)


def test_a_power_flow_on_a_fixed_process_dispatch_reproduces_the_optimise_s_port_flows() -> None:
    # Arrange
    network = _build_process_network()
    _, optimized = _solve(network, fix_optimal_dispatch=True)

    # Act
    run = _settled(optimized.solve(method=PF))

    # Assert
    assert run.output_version_id is not None
    flowed = Project.get("acme").get_network("plant", version_id=run.output_version_id)
    for port in ("p0", "p1"):
        assert _read_values(flowed, "Process", "turbine", port) == pytest.approx(
            _read_values(optimized, "Process", "turbine", port)
        )


def test_an_unticked_optimise_writes_no_set_point_and_no_fixed_capacity(network: Network) -> None:
    # Act
    run, written = _solve(network)

    # Assert
    assert _read_title(network, run) == "Optimize run of v1"
    wind = written.model.find_component(ComponentKey(name="wind", component_type="Generator"))
    assert wind is not None
    assert {"p_set", "p_nom"}.isdisjoint(parameter.attribute for parameter in wind.parameters)
    assert _read_values(written, "Generator", "wind", "p_nom_extendable") == [1.0]


def _build_power_flow_version() -> Network:
    """A power flow solves no capacity, so its version holds no optimum, only a dispatch. Gas
    runs at its set point, and the slack, set to 0, takes the 20 MW left of the load."""
    network = Network(name="flowed", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "demand", bus="b0", p_set=50.0)
    network.add_component(
        "Generator",
        "gas",
        bus="b0",
        p_nom=100.0,
        p_nom_extendable=True,
        p_set=30.0,
        marginal_cost=50.0,
    )
    network.add_component("Generator", "slack", bus="b0", p_nom=100.0, p_set=0.0, control="Slack")
    Project.create("acme").save_network(network, title="v1")
    flowed = _settled(network.solve(method=PF))
    assert flowed.output_version_id is not None
    return Project.get("acme").get_network("flowed", version_id=flowed.output_version_id)


def test_a_capacities_fix_on_a_power_flow_s_version_fixes_no_capacity() -> None:
    # Arrange
    solved = _build_power_flow_version()

    # Act
    run = _settled(solved.solve(method=FIX_CAPACITIES))

    # Assert
    assert run.output_version_id is not None
    written = Project.get("acme").get_network("flowed", version_id=run.output_version_id)
    assert _read_values(written, "Generator", "gas", "p_nom") == [100.0]
    assert _read_values(written, "Generator", "gas", "p_nom_extendable") == [1.0]


def test_a_dispatch_fix_on_a_power_flow_s_version_sets_each_set_point_to_its_dispatch() -> None:
    # Arrange
    solved = _build_power_flow_version()

    # Act
    run = _settled(solved.solve(method=FIX_DISPATCH))

    # Assert
    assert run.output_version_id is not None
    written = Project.get("acme").get_network("flowed", version_id=run.output_version_id)
    assert _read_values(solved, "Generator", "slack", "p") == pytest.approx([20.0, 20.0])
    assert _read_values(written, "Generator", "slack", "p_set") == pytest.approx([20.0, 20.0])
