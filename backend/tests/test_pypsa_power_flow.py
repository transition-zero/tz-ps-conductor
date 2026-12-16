"""PyPSA's power flow writes its results with no objective, and a run where some timesteps
do not converge succeeds with a warning, through the real solver, on every warehouse kind."""

from __future__ import annotations

import json
import math

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    FailureReason,
    MethodWrites,
    Run,
)
from tz_ps_pypsa.methods import PF
from tz_ps_pypsa.stochastic_scenarios import NO_STOCHASTIC_SCENARIOS
from tz_ps_runner import JobStatus, SolveRun
from tz_ps_testing.paths import BACKEND

from tests.support.solved_values import values_of
from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import get_measures_retry_token, get_runner
from tz_ps_conductor.measures_backfill import list_missing_measures
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_BEYOND_THE_LINE = 5000.0
"""A load the line cannot carry at any voltage, so Newton-Raphson finds no solution."""


def _build_network(demand: list[float]) -> Network:
    network = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1", "t2"]
    network.add_component("Bus", "b0", v_nom=110.0)
    network.add_component("Bus", "b1", v_nom=110.0)
    network.add_component("Line", "l", bus0="b0", bus1="b1", x=10.0, r=1.0, s_nom=100.0)
    network.add_component("Generator", "slack", bus="b0", p_nom=10000.0, marginal_cost=1.0)
    network.add_component("Load", "demand", bus="b1", p_set=demand)
    Project.create("acme").save_network(network, title="v1")
    return network


def _finish(job: SolveRun) -> Run:
    wait_until(lambda: job.find_outcome() is not None)
    return job.runner.get_run(job.run_id)


def _read_written(run: Run) -> Network:
    assert run.output_version_id is not None
    return Project.get("acme").get_network("grid", version_id=run.output_version_id)


def _values(network: Network, component_type: str, name: str, attribute: str) -> list[float]:
    component = network.model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    return values_of(component.parameters, attribute)


@pytest.mark.usefixtures("warehouse_kind")
def test_a_power_flow_writes_voltages_and_flows_and_no_objective() -> None:
    # Arrange
    network = _build_network([50.0, 40.0, 60.0])

    # Act
    job = network.solve(method=PF)
    run = _finish(job)

    # Assert
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    written = _read_written(run)
    voltages = _values(written, "Bus", "b1", "v_mag_pu")
    assert len(voltages) == 3
    assert all(0.9 < voltage < 1.0 for voltage in voltages)
    assert len(_values(written, "Bus", "b1", "v_ang")) == 3
    assert _values(written, "Line", "l", "p0") == pytest.approx([50.0, 40.0, 60.0], rel=1e-2)
    assert OBJECTIVE not in written.model.metadata
    assert (run.objective, run.solve_seconds, run.warnings) == (None, None, ())


@pytest.mark.usefixtures("warehouse_kind")
def test_a_power_flow_some_timesteps_of_which_do_not_converge_succeeds_with_a_warning() -> None:
    # Arrange
    network = _build_network([50.0, _BEYOND_THE_LINE, 60.0])

    # Act
    job = network.solve(method=PF)
    run = _finish(job)

    # Assert
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    (warning,) = run.warnings
    assert warning.type == "pf-not-converged"
    assert "1 timestep" in warning.detail
    assert "t1" in warning.detail
    outcome = job.find_outcome()
    assert outcome is not None
    assert outcome.warnings == run.warnings
    metadata = _read_written(run).model.metadata
    assert json.loads(str(metadata["pf_not_converged"])) == ["t1"]
    assert 0.0 <= float(metadata["pf_max_error"]) < 1e-6


@pytest.mark.usefixtures("warehouse_kind")
def test_a_power_flow_no_timestep_of_which_converges_fails() -> None:
    # Arrange
    network = _build_network([_BEYOND_THE_LINE] * 3)

    # Act
    job = network.solve(method=PF)
    _finish(job)

    # Assert
    outcome = job.find_outcome()
    assert outcome is not None
    assert job.get_status() is JobStatus.FAILED
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert outcome.detail is not None
    assert "converged at no timestep" in outcome.detail


def test_a_power_flow_on_dc_buses_joined_by_lines_fails_naming_them() -> None:
    # Arrange
    network = Network.load_network_file(
        tz_ps_pypsa.FRAMEWORK_NAME,
        BACKEND / "tests" / "fixtures" / "pypsa_examples" / "ac_dc_meshed.nc",
        name="meshed",
    )
    Project.create("acme").save_network(network, title="v1")

    # Act
    job = network.solve(method=PF)
    _finish(job)

    # Assert
    outcome = job.find_outcome()
    assert outcome is not None
    assert job.get_status() is JobStatus.FAILED
    assert outcome.failure_reason is FailureReason.INVALID
    assert outcome.detail is not None
    assert "DC buses joined by lines" in outcome.detail
    assert "'Norwich DC'" in outcome.detail


def test_a_power_flow_takes_its_tolerance_from_the_run() -> None:
    """A tolerance no error exceeds counts every timestep converged at the flat start."""
    # Arrange
    network = _build_network([50.0, _BEYOND_THE_LINE, 60.0])

    # Act
    run = _finish(network.solve(method=PF, params={"x_tol": 1e12}))

    # Assert
    assert run.warnings == ()
    metadata = _read_written(run).model.metadata
    assert json.loads(str(metadata["pf_not_converged"])) == []
    assert math.isfinite(float(metadata["pf_max_error"]))


def test_a_power_flow_on_a_solved_version_leaves_out_the_earlier_run_s_results() -> None:
    # Arrange
    network = _build_network([50.0, 40.0, 60.0])
    optimized = _finish(network.solve())

    # Act
    run = _finish(_read_written(optimized).solve(method=PF))

    # Assert
    written = _read_written(run)
    component = written.model.find_component(ComponentKey(name="slack", component_type="Generator"))
    assert component is not None
    held = {parameter.attribute for parameter in component.parameters}
    assert "p" in held
    assert {"p_nom_opt", "mu_upper"}.isdisjoint(held), held


def test_a_power_flow_writes_its_measures() -> None:
    # Arrange
    network = _build_network([50.0, 40.0, 60.0])

    # Act
    job = network.solve(method=PF)
    _finish(job)

    # Assert
    runner = job.runner
    key, version = runner.get_authored_version(job.run_id)
    assert runner.networks.keeps_run_values
    assert (
        list_missing_measures(
            runner.networks,
            key,
            version,
            runner.solvers,
            retry_token=get_measures_retry_token(),
        )
        == []
    )


def test_the_power_flow_is_listed_writing_results_with_no_objective_and_its_options() -> None:
    # Act
    methods = {method.name: method for method in get_runner().list_methods("pypsa")}

    # Assert
    assert list(methods) == ["optimize", "pf", "fix_optimal_capacities", "fix_optimal_dispatch"]
    method = methods[PF]
    assert method.preconditions == (NO_STOCHASTIC_SCENARIOS,)
    assert method.writes is MethodWrites.RESULTS
    assert method.has_objective is False
    assert [option.name for option in method.options.options] == [
        "x_tol",
        "use_seed",
        "distribute_slack",
        "slack_weights",
    ]
    assert method.description
