from __future__ import annotations

import importlib.util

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
from tz_ps_ports import SolveFailure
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


@requires_pypsa
def test_export_rejects_a_network_carrying_a_per_timestep_series() -> None:
    # The export emits only static metadata and the solution reader handles one
    # snapshot, so a time-varying network must fail loudly rather than solve incorrectly.
    model = _single_bus_network(generator_capacity=2000)
    generator = model.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    generator.p_max_pu = (0.5, 0.6)  # attach a per-timestep series
    with pytest.raises(ValueError, match="per-timestep series"):
        export_pypsa_network(model)


@requires_pypsa
def test_export_rejects_a_network_with_multiple_timesteps() -> None:
    model = _single_bus_network(generator_capacity=2000)
    model.timesteps = ("2024-01-01", "2024-01-02")
    with pytest.raises(ValueError, match="multiple timesteps"):
        export_pypsa_network(model)


def _solved_generator(model: NetworkModel) -> tuple[Parameter, ...]:
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)
    return extract_results(model, solved).parameters[_GENERATOR]


@requires_pypsa
def test_extract_results_reports_a_solved_output() -> None:
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000))

    dispatch = next(each for each in parameters if each.attribute == "p")
    assert [float(value) for value in dispatch.values] == pytest.approx([500.0])


@requires_pypsa
def test_extract_results_copies_no_input_field() -> None:
    """An input and an output have to stay distinguishable once stored, which copying
    the component's own metadata would end. pypsa's static frame carries both."""
    parameters = _solved_generator(_expandable_network())

    reported = {each.attribute for each in parameters}
    assert reported.isdisjoint({"bus", "p_nom", "marginal_cost", "capital_cost"})


@requires_pypsa
def test_extract_results_reports_only_fields_the_framework_calls_outputs() -> None:
    parameters = _solved_generator(_single_bus_network(generator_capacity=2000))

    framework = Framework.get(FRAMEWORK_NAME)
    outputs = {
        each.name for each in framework.parameters_by_type("Generator") if each.is_output_field
    }
    assert {each.attribute for each in parameters} <= outputs


@requires_pypsa
def test_solve_reports_the_dispatch_and_the_objective() -> None:
    result = PyPSASolver().solve(_single_bus_network(generator_capacity=2000), {})

    dispatch = next(each for each in result.result_parameters[_GENERATOR] if each.attribute == "p")
    assert [float(value) for value in dispatch.values] == pytest.approx([500.0])
    # 500 MW at a marginal cost of 10.
    assert result.attribute(OBJECTIVE) == pytest.approx(5000.0)


@requires_pypsa
def test_solve_reports_how_long_it_took() -> None:
    result = PyPSASolver().solve(_single_bus_network(generator_capacity=2000), {})

    assert float(result.attribute(SOLVE_TIME)) >= 0.0


@requires_pypsa
def test_solve_names_the_framework_its_component_types_belong_to() -> None:
    result = PyPSASolver().solve(_single_bus_network(generator_capacity=2000), {})

    # Compared through the registry, which tidies a name, rather than by spelling.
    assert Framework.get(result.framework_name) is Framework.get(FRAMEWORK_NAME)


@requires_pypsa
def test_solve_indexes_its_values_by_the_snapshot_pypsa_invented() -> None:
    """The input network declares no timesteps, so without this the values would have
    no axis to align to."""
    result = PyPSASolver().solve(_single_bus_network(generator_capacity=2000), {})

    assert len(result.timesteps) == 1


@requires_pypsa
def test_solve_maps_an_infeasible_model_to_a_solve_failure() -> None:
    with pytest.raises(SolveFailure) as raised:
        PyPSASolver().solve(_single_bus_network(generator_capacity=100), {})

    assert raised.value.reason is FailureReason.INFEASIBLE


def test_ambiguous_infeasibility_maps_to_infeasible() -> None:
    assert _failure_reason("infeasible_or_unbounded") is FailureReason.INFEASIBLE


def test_solving_keeps_the_values_the_framework_does_not_declare() -> None:
    """`unmapped` carries what an import found and the framework declares nothing
    about. A solve rebuilds each component from its metadata, and metadata excludes
    `unmapped`, so without carrying it explicitly a solved network loses it."""
    from unittest.mock import MagicMock

    from tz_ps_models import ComponentModel, NetworkModel
    from tz_ps_solver_pypsa.statics import extract_solution

    model = NetworkModel(name="n", framework_name="PyPSA", timesteps=("t0",))
    model.add_or_replace(
        ComponentModel(name="b1", component_type="Bus", unmapped={"country": "DE"})
    )

    solved = MagicMock()
    solved.snapshots = ["t0"]
    result = extract_solution(model, solved)

    carried = result.get(ComponentKey("b1", "Bus"))
    assert carried is not None
    assert carried.unmapped == {"country": "DE"}
