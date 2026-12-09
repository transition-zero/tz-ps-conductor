from __future__ import annotations

import json
from typing import Any

import pytest
from tz_ps_models import OBJECTIVE, FailureReason, NetworkModel, NetworkStatus
from tz_ps_ports import ObjectNotFoundError, SolveError, SolverDependencies
from tz_ps_solver_calliope import CalliopeSolver
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FIX_CAPACITIES = "fix_optimal_capacities"


def _build_solved_conversion(**tech: Any) -> NetworkModel:
    """A boiler whose plan found a different flow capacity for the gas it takes in and the
    heat it puts out."""
    return NetworkModel.model_validate(
        {
            "name": "one-node",
            "framework_name": "calliope",
            "timesteps": ["2005-01-01 00:00", "2005-01-01 01:00"],
            "status": NetworkStatus.SUCCEEDED.value,
            "metadata": {OBJECTIVE: 1.0},
            "components": [
                {"component_type": "Node", "name": "region1"},
                {
                    "component_type": "Tech",
                    "name": "boiler",
                    "base_tech": "conversion",
                    "carrier_in[carriers=gas]": True,
                    "carrier_out[carriers=heat]": True,
                    **tech,
                },
                {
                    "component_type": "TechNode",
                    "name": "boiler@region1",
                    "tech": "boiler",
                    "node": "region1",
                },
            ],
            "parameters": [
                {
                    "component_type": "TechNode",
                    "component_name": "boiler@region1",
                    "attribute": f"flow_cap[carriers={carrier}]",
                    "value_kind": "constant",
                    "values": [value],
                }
                for carrier, value in (("gas", 120.0), ("heat", 100.0))
            ],
        }
    )


def test_a_fix_is_refused_when_a_bound_names_too_few_dimensions_for_the_optima(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(
        _build_solved_conversion(flow_cap_max=500.0), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "'boiler'" in str(raised.value)
    with pytest.raises(ObjectNotFoundError):
        request.output_handover.open_topology_for_read()


def test_a_bound_no_component_names_takes_the_fewest_dimensions_that_hold_the_optima_apart(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(_build_solved_conversion(), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    with written.open_topology_for_read() as stream:
        document = json.loads(stream.read().decode("utf-8"))
    bounds = {
        parameter["attribute"]: parameter["values"]
        for parameter in document["parameters"]
        if parameter["component_name"] == "boiler@region1"
    }
    assert bounds == {
        "flow_cap_min[carriers=gas]": [120.0],
        "flow_cap_max[carriers=gas]": [120.0],
        "flow_cap_min[carriers=heat]": [100.0],
        "flow_cap_max[carriers=heat]": [100.0],
    }
