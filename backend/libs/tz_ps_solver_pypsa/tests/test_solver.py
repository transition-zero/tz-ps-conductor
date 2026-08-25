from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    ComponentKey,
    FailureReason,
    Framework,
    NetworkModel,
    Parameter,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import SeriesDestination, SolveFailure, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver, _failure_reason
from tz_ps_solver_pypsa.statics import export_pypsa_network, extract_results

_GENERATOR = ComponentKey(name="gen_1", component_type="Generator")


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


requires_pypsa = pytest.mark.skipif(not _pypsa_installed(), reason="pypsa runtime required")


def _single_bus_network(generator_capacity: float) -> NetworkModel:
    """One bus, one load of 500 MW, one generator sized by ``generator_capacity``."""
    return NetworkModel.model_validate(
        {
            "name": "example-1",
            "framework_name": FRAMEWORK_NAME,
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 500},
                {
                    "component_type": "Generator",
                    "name": "gen_1",
                    "bus": "zone_1",
                    "p_nom": generator_capacity,
                    "marginal_cost": 10,
                },
            ],
        }
    )


def _expandable_network() -> NetworkModel:
    """The same one bus and 500 MW load, with the generator's capacity to be chosen."""
    model = _single_bus_network(generator_capacity=0)
    generator = model.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    generator.p_nom_extendable = True
    generator.capital_cost = 1
    return model


def test_is_provisioned_reflects_pypsa_availability() -> None:
    assert PyPSASolver().is_provisioned() == _pypsa_installed()


@requires_pypsa
def test_export_builds_a_pypsa_network_mirroring_the_model() -> None:
    pypsa_network = export_pypsa_network(_single_bus_network(generator_capacity=2000))

    assert pypsa_network.name == "example-1"
    assert list(pypsa_network.buses.index) == ["zone_1"]
    assert list(pypsa_network.loads.index) == ["load_1"]
    assert list(pypsa_network.generators.index) == ["gen_1"]
    assert pypsa_network.generators.at["gen_1", "p_nom"] == 2000


def _time_resolved_network() -> NetworkModel:
    """Three snapshots, a load that varies across them, and one generator to meet it."""
    model = _single_bus_network(generator_capacity=2000)
    model.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")
    load = model.get(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    load.p_set = (100.0, 200.0, 150.0)
    return model


@requires_pypsa
def test_export_carries_the_networks_timesteps_over_as_snapshots() -> None:
    pypsa_network = export_pypsa_network(_time_resolved_network())

    assert len(pypsa_network.snapshots) == 3


@requires_pypsa
def test_export_carries_a_per_timestep_series_over() -> None:
    pypsa_network = export_pypsa_network(_time_resolved_network())

    varying = pypsa_network.components["Load"].dynamic["p_set"]["load_1"]
    assert [float(value) for value in varying] == pytest.approx([100.0, 200.0, 150.0])


def _destination(root: Path) -> SeriesDestination:
    return SeriesDestination(root / "handover", 1_073_741_824, root / "duckdb-temp")


def _solved_generator(model: NetworkModel, root: Path) -> tuple[Parameter, ...]:
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)
    return extract_results(model, solved, _destination(root)).parameters[_GENERATOR]


def _handed_over(root: Path, component_type: str, attribute: str, name: str) -> list[float]:
    """What the solve wrote to parquet, read back the way a warehouse would."""
    import duckdb

    with duckdb.connect() as connection:
        found = connection.execute(
            "SELECT value FROM read_parquet(?) WHERE component_type = ? AND attribute = ? "
            "AND component_name = ? ORDER BY timestep_index",
            [f"{(root / 'handover').as_posix()}/*.parquet", component_type, attribute, name],
        ).fetchall()
    return [float(value) for (value,) in found]


@requires_pypsa
def test_a_solved_series_goes_to_parquet_rather_than_to_values(tmp_path: Path) -> None:
    solved = export_pypsa_network(_single_bus_network(generator_capacity=2000))
    solved.optimize(include_objective_constant=False)

    extract_results(_single_bus_network(generator_capacity=2000), solved, _destination(tmp_path))

    assert _handed_over(tmp_path, "Generator", "p", "gen_1") == pytest.approx([500.0])


@requires_pypsa
def test_a_time_resolved_solve_reports_one_value_per_snapshot(tmp_path: Path) -> None:
    model = _time_resolved_network()
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)

    extract_results(model, solved, _destination(tmp_path))

    dispatch = _handed_over(tmp_path, "Generator", "p", "gen_1")
    assert dispatch == pytest.approx([100.0, 200.0, 150.0])


@requires_pypsa
def test_a_solved_series_is_not_a_result_parameter(tmp_path: Path) -> None:
    """A per-snapshot value never becomes a Python float on the way out, so it is not
    among the parameters the result carries."""
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000), tmp_path)

    assert "p" not in {each.attribute for each in parameters}


@requires_pypsa
def test_extract_results_reports_a_whole_horizon_output(tmp_path: Path) -> None:
    """The capacity an expansion chose is one number covering every snapshot, so it is a
    constant rather than a series."""
    parameters = _solved_generator(_expandable_network(), tmp_path)

    capacity = next(each for each in parameters if each.attribute == "p_nom_opt")
    assert capacity.value_kind is ValueKind.CONSTANT
    assert [float(value) for value in capacity.values] == pytest.approx([500.0])


@requires_pypsa
def test_extract_results_copies_no_input_field(tmp_path: Path) -> None:
    """An input and an output have to stay distinguishable once stored, which copying
    the component's own metadata would end. pypsa's static frame carries both."""
    parameters = _solved_generator(_expandable_network(), tmp_path)

    reported = {each.attribute for each in parameters}
    assert reported.isdisjoint({"bus", "p_nom", "marginal_cost", "capital_cost"})


@requires_pypsa
def test_extract_results_reports_only_fields_the_framework_calls_outputs(tmp_path: Path) -> None:
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000), tmp_path)

    framework = Framework.get(FRAMEWORK_NAME)
    outputs = {
        each.name for each in framework.parameters_by_type("Generator") if each.is_output_field
    }
    assert {each.attribute for each in parameters} <= outputs


@requires_pypsa
def test_solve_reports_the_dispatch_and_the_objective(tmp_path: Path) -> None:
    result = PyPSASolver().solve(
        SolveRequest(_single_bus_network(generator_capacity=2000), {}, _destination(tmp_path))
    )

    assert _handed_over(tmp_path, "Generator", "p", "gen_1") == pytest.approx([500.0])
    # 500 MW at a marginal cost of 10.
    assert result.attribute(OBJECTIVE) == pytest.approx(5000.0)


@requires_pypsa
def test_solve_names_where_it_wrote_its_series(tmp_path: Path) -> None:
    result = PyPSASolver().solve(
        SolveRequest(_single_bus_network(generator_capacity=2000), {}, _destination(tmp_path))
    )

    assert result.series is not None
    assert result.series.location == _destination(tmp_path).location


@requires_pypsa
def test_solve_reports_how_long_it_took(tmp_path: Path) -> None:
    result = PyPSASolver().solve(
        SolveRequest(_single_bus_network(generator_capacity=2000), {}, _destination(tmp_path))
    )

    assert float(result.attribute(SOLVE_TIME)) >= 0.0


@requires_pypsa
def test_solve_names_the_framework_its_component_types_belong_to(tmp_path: Path) -> None:
    result = PyPSASolver().solve(
        SolveRequest(_single_bus_network(generator_capacity=2000), {}, _destination(tmp_path))
    )

    # Compared through the registry, which tidies a name, rather than by spelling.
    assert Framework.get(result.framework_name) is Framework.get(FRAMEWORK_NAME)


@requires_pypsa
def test_solve_indexes_its_values_by_the_snapshot_pypsa_invented(tmp_path: Path) -> None:
    """The input network declares no timesteps, so without this the values would have
    no axis to align to."""
    result = PyPSASolver().solve(
        SolveRequest(_single_bus_network(generator_capacity=2000), {}, _destination(tmp_path))
    )

    assert len(result.timesteps) == 1


@requires_pypsa
def test_solve_maps_an_infeasible_model_to_a_solve_failure(tmp_path: Path) -> None:
    with pytest.raises(SolveFailure) as raised:
        PyPSASolver().solve(
            SolveRequest(_single_bus_network(generator_capacity=100), {}, _destination(tmp_path))
        )

    assert raised.value.reason is FailureReason.INFEASIBLE


def test_ambiguous_infeasibility_maps_to_infeasible() -> None:
    assert _failure_reason("infeasible_or_unbounded") is FailureReason.INFEASIBLE
