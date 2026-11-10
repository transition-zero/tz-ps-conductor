"""PyPSA's fix methods write a version of changed inputs from the optimum a solve found,
through the real solver, on every warehouse kind."""

from __future__ import annotations

import json

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_models import (
    RESULTS_RUN_ID,
    ComponentKey,
    MethodNotApplicableError,
    MethodPrecondition,
    MethodWrites,
    NetworkStatus,
    Run,
)
from tz_ps_runner import JobStatus, SolveRun

from tests.support.solved_values import values_of
from tests.support.waits import wait_until
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_runner
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

FIX_CAPACITIES = "fix_optimal_capacities"

FIX_DISPATCH = "fix_optimal_dispatch"


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL],
    ids=lambda kind: kind.value,
)
def warehouse_kind(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> WarehouseKind:
    kind: WarehouseKind = request.param
    storage: dict[str, str] = {"warehouse_kind": kind.value}
    if kind is WarehouseKind.POSTGRESQL:
        storage["warehouse_url"] = request.getfixturevalue("postgresql_url")
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return kind


@pytest.fixture
def network() -> Network:
    """Wind is extendable and cheaper than gas, which cannot meet the load alone, so the
    solve builds wind and dispatches both."""
    network = Network(name="baseline", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "demand", bus="b0", p_set=60.0)
    network.add_component("Generator", "gas", bus="b0", p_nom=50.0, marginal_cost=50.0)
    network.add_component(
        "Generator",
        "wind",
        bus="b0",
        p_nom_extendable=True,
        capital_cost=10.0,
        p_max_pu=[0.3, 0.6],
    )
    Project.create("acme").save_network(network, title="v1")
    return network


def _settled(job: SolveRun) -> Run:
    wait_until(lambda: job.find_outcome() is not None)
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    return job.runner.get_run(job.run_id)


@pytest.fixture
def solved(network: Network) -> Network:
    _settled(network.solve())
    return network.get_results()


@pytest.fixture
def solved_from(network: Network, solved: Network) -> Network:
    """The version the solve read, whose child holds the results, where versions are kept;
    the one stored version, which the solve overwrote, where they are not."""
    project = Project.get("acme")
    return network if project.keeps_history else project.get_network("baseline")


def _fix(network: Network, method: str) -> tuple[Run, Network]:
    run = _settled(network.solve(method=method))
    assert run.output_version_id is not None
    written = Project.get("acme").get_network("baseline", version_id=run.output_version_id)
    return run, written


def _read_values(network: Network, name: str, attribute: str) -> list[float]:
    """A constant set when the component was added is held as one of its attributes, and
    one a fix wrote as a parameter."""
    component_type = "Load" if name == "demand" else "Generator"
    component = network.model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    if attribute in component.metadata:
        return [float(component.metadata[attribute])]
    return values_of(component.parameters, attribute)


@pytest.mark.usefixtures("warehouse_kind")
def test_fixing_capacities_makes_each_extendable_capacity_the_optimum_and_not_extendable(
    solved_from: Network, solved: Network
) -> None:
    # Act
    _, written = _fix(solved_from, FIX_CAPACITIES)

    # Assert
    assert _read_values(written, "wind", "p_nom") == _read_values(solved, "wind", "p_nom_opt")
    assert _read_values(written, "wind", "p_nom_extendable") == [0.0]
    assert _read_values(written, "gas", "p_nom") == [50.0]


@pytest.mark.usefixtures("warehouse_kind")
def test_the_version_a_fix_writes_holds_no_results(solved_from: Network, solved: Network) -> None:
    # Act
    run, written = _fix(solved_from, FIX_CAPACITIES)

    # Assert
    assert written.model.status is NetworkStatus.NOT_RUN
    assert RESULTS_RUN_ID not in written.model.metadata
    assert not written.has_results()
    component = written.model.find_component(ComponentKey(name="wind", component_type="Generator"))
    assert component is not None
    assert {"p_nom_opt", "p"}.isdisjoint(parameter.attribute for parameter in component.parameters)
    assert (run.objective, run.solve_seconds) == (None, None)


@pytest.mark.usefixtures("warehouse_kind")
def test_fixing_capacities_reads_the_optimum_of_the_results_version_itself(
    solved: Network,
) -> None:
    # Act
    _, written = _fix(solved, FIX_CAPACITIES)

    # Assert
    assert _read_values(written, "wind", "p_nom") == _read_values(solved, "wind", "p_nom_opt")


@pytest.mark.usefixtures("warehouse_kind")
def test_fixing_dispatch_sets_each_set_point_to_the_dispatch_the_solve_found(
    solved_from: Network, solved: Network
) -> None:
    # Act
    _, written = _fix(solved_from, FIX_DISPATCH)

    # Assert
    assert _read_values(written, "gas", "p_set") == _read_values(solved, "gas", "p")
    assert _read_values(written, "wind", "p_set") == _read_values(solved, "wind", "p")
    assert _read_values(written, "demand", "p_set") == [60.0, 60.0]
    assert _read_values(written, "wind", "p_nom_extendable") == [1.0]


@pytest.mark.parametrize("method", [FIX_CAPACITIES, FIX_DISPATCH])
def test_a_fix_is_refused_on_a_version_holding_no_results(network: Network, method: str) -> None:
    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method=method)

    # Assert
    assert (refused.value.method, refused.value.reason) == (
        method,
        MethodPrecondition.HAS_RESULTS,
    )


def test_the_fix_methods_are_listed_needing_results_and_writing_inputs() -> None:
    # Act
    methods = {method.name: method for method in get_runner().list_methods("pypsa")}

    # Assert
    assert list(methods) == ["optimize", "pf", FIX_CAPACITIES, FIX_DISPATCH]
    for name in (FIX_CAPACITIES, FIX_DISPATCH):
        method = methods[name]
        assert method.preconditions == (MethodPrecondition.HAS_RESULTS,)
        assert method.writes is MethodWrites.INPUTS
        assert method.has_objective is False
        assert method.options.options == ()
        assert method.description
