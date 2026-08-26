from __future__ import annotations

import importlib.util

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import ComponentKey, FailureReason, NetworkModel
from tz_ps_ports import SolveFailure
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver, _failure_reason
from tz_ps_solver_pypsa.statics import export_pypsa_network, extract_solution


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


@requires_pypsa
def test_extract_solution_folds_outputs_onto_inputs() -> None:
    model = _single_bus_network(generator_capacity=2000)
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)

    result = extract_solution(model, solved)

    generator = result.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert generator.metadata["bus"] == "zone_1"  # input preserved
    assert generator.metadata["p"] == pytest.approx(500.0)  # solved output folded in


@requires_pypsa
def test_extract_solution_folds_a_whole_horizon_output_onto_inputs() -> None:
    model = _expandable_network()
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)

    result = extract_solution(model, solved)

    generator = result.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert generator.metadata["p_nom_opt"] == pytest.approx(500.0)


@requires_pypsa
def test_extract_solution_leaves_an_input_as_the_caller_spelled_it() -> None:
    """pypsa's static frame carries the inputs too, so an unfiltered read would
    overwrite them with whatever pypsa normalised them to."""
    model = _expandable_network()
    solved = export_pypsa_network(model)
    solved.optimize(include_objective_constant=False)

    result = extract_solution(model, solved)

    generator = result.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert generator.metadata["p_nom"] == pytest.approx(0.0)
    assert generator.metadata["marginal_cost"] == pytest.approx(10.0)


@requires_pypsa
def test_solve_returns_a_solved_network_with_dispatch() -> None:
    result = PyPSASolver().solve(_single_bus_network(generator_capacity=2000), {})

    generator = result.network.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert generator.metadata["p"] == pytest.approx(500.0)
    # 500 MW at a marginal cost of 10.
    assert result.objective == pytest.approx(5000.0)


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
