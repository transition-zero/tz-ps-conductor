from __future__ import annotations

import json
from typing import Any

import pytest
from tz_ps_calliope.capacities import is_every_capacity_fixed
from tz_ps_calliope.run_warnings import CAPACITIES_NOT_FIXED
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    NetworkModel,
    NetworkStatus,
    build_fix_applied_key,
)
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


def _read_topology(written: Any) -> dict[str, Any]:
    with written.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _read_constants(document: dict[str, Any], name: str) -> dict[str, float]:
    return {
        parameter["attribute"]: parameter["values"][0]
        for parameter in document["parameters"]
        if parameter["component_name"] == name and parameter["value_kind"] == "constant"
    }


def _hold_stale_capacity(model: NetworkModel) -> NetworkModel:
    """As a version holding an earlier run's results does."""
    document = model.model_dump(mode="json")
    document["parameters"].append(
        {
            "component_type": "TechNode",
            "component_name": "csp@region1_3",
            "attribute": "flow_cap[carriers=power]",
            "value_kind": "constant",
            "values": [1.0],
        }
    )
    return NetworkModel.model_validate(document)


def test_a_ticked_plan_bounds_each_capacity_at_the_optimum_it_found_not_the_one_held(
    load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    # Arrange
    model = _hold_stale_capacity(load_calliope_fixture("national_scale"))
    request = build_solve_request(model, {FIX_CAPACITIES: True})
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    document = _read_topology(written)
    csp = _read_constants(document, "csp@region1_3")
    optimum = csp["flow_cap[carriers=power]"]
    assert optimum != 1.0
    assert (csp["flow_cap_min"], csp["flow_cap_max"]) == (optimum, optimum)
    assert document["metadata"][build_fix_applied_key(FIX_CAPACITIES)] == "capacities"
    assert OBJECTIVE in document["metadata"]


def test_an_unticked_plan_writes_no_bound_and_no_record_of_a_fix(
    load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    # Arrange
    request = build_solve_request(load_calliope_fixture("national_scale"))
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    document = _read_topology(written)
    assert not [
        parameter
        for parameter in document["parameters"]
        if parameter["attribute"].split("[")[0].endswith(("_min", "_max"))
    ]
    assert build_fix_applied_key(FIX_CAPACITIES) not in document["metadata"]


def _build_unnamed_bound_plan() -> NetworkModel:
    """Biogas and the heat demand sort before the turbine, so their bounds are worked out
    before the turbine's ``flow_cap_max``, which names no carrier while the turbine's gas
    and heat capacities differ, is refused."""
    timesteps = ["2005-01-01 00:00", "2005-01-01 01:00"]
    return NetworkModel.model_validate(
        {
            "name": "one-node",
            "framework_name": "calliope",
            "timesteps": timesteps,
            "components": [
                {"component_type": "Global", "name": "global"},
                {"component_type": "Node", "name": "region1"},
                {
                    "component_type": "Tech",
                    "name": "biogas",
                    "base_tech": "supply",
                    "carrier_out[carriers=gas]": True,
                    "lifetime": 25.0,
                    "cost_flow_cap[costs=monetary]": 1.0,
                    "cost_interest_rate[costs=monetary]": 0.1,
                },
                {
                    "component_type": "Tech",
                    "name": "demand_heat",
                    "base_tech": "demand",
                    "carrier_in[carriers=heat]": True,
                },
                {
                    "component_type": "Tech",
                    "name": "turbine",
                    "base_tech": "conversion",
                    "carrier_in[carriers=gas]": True,
                    "carrier_out[carriers=heat]": True,
                    "flow_out_eff": 0.5,
                    "flow_cap_max": 500.0,
                    "lifetime": 25.0,
                    "cost_flow_cap[costs=monetary]": 1.0,
                    "cost_interest_rate[costs=monetary]": 0.1,
                },
                {
                    "component_type": "TechNode",
                    "name": "biogas@region1",
                    "tech": "biogas",
                    "node": "region1",
                },
                {
                    "component_type": "TechNode",
                    "name": "demand_heat@region1",
                    "tech": "demand_heat",
                    "node": "region1",
                    "sink_use_equals": [10.0, 20.0],
                },
                {
                    "component_type": "TechNode",
                    "name": "turbine@region1",
                    "tech": "turbine",
                    "node": "region1",
                },
            ],
        }
    )


def test_a_ticked_plan_that_cannot_name_a_bound_keeps_its_results_and_writes_no_bound(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(_build_unnamed_bound_plan(), {FIX_CAPACITIES: True})
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    document = _read_topology(written)
    assert _read_constants(document, "biogas@region1")["flow_cap[carriers=gas]"] > 0
    turbine = _read_constants(document, "turbine@region1")
    assert turbine["flow_cap[carriers=gas]"] != turbine["flow_cap[carriers=heat]"]
    assert not [
        parameter
        for parameter in document["parameters"]
        if parameter["attribute"].split("[")[0].endswith(("_min", "_max"))
    ]
    metadata = document["metadata"]
    assert build_fix_applied_key(FIX_CAPACITIES) not in metadata
    assert "'turbine'" in metadata[CAPACITIES_NOT_FIXED]
    assert OBJECTIVE in metadata


def _constant(component_type: str, name: str, attribute: str, value: float) -> dict[str, Any]:
    return {
        "component_type": component_type,
        "component_name": name,
        "attribute": attribute,
        "value_kind": "constant",
        "values": [value],
    }


def _build_solved_network(
    components: list[dict[str, Any]], optima: list[dict[str, Any]]
) -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "solved",
            "framework_name": "calliope",
            "timesteps": ["2005-01-01 00:00", "2005-01-01 01:00"],
            "status": NetworkStatus.SUCCEEDED.value,
            "metadata": {OBJECTIVE: 1.0},
            "components": components,
            "parameters": optima,
        }
    )


def _build_shared_bound_network(held_on: str, demand: float) -> NetworkModel:
    """A gas plant and a demand at one node, which holds flow_cap_max on the Global or on
    the Node; the plan found the plant's flow capacity 20."""
    shared = {"flow_cap_max": 500.0}
    return _build_solved_network(
        [
            {
                "component_type": "Global",
                "name": "global",
                **(shared if held_on == "Global" else {}),
            },
            {"component_type": "Node", "name": "region1", **(shared if held_on == "Node" else {})},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {
                "component_type": "Tech",
                "name": "demand_power",
                "base_tech": "demand",
                "carrier_in[carriers=power]": True,
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
            {
                "component_type": "TechNode",
                "name": "demand_power@region1",
                "tech": "demand_power",
                "node": "region1",
            },
        ],
        [
            _constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 20.0),
            _constant("TechNode", "demand_power@region1", "flow_cap[carriers=power]", demand),
        ],
    )


def _list_bounds(document: dict[str, Any]) -> dict[tuple[str, str, str], float]:
    return {
        (parameter["component_type"], parameter["component_name"], parameter["attribute"]): (
            parameter["values"][0]
        )
        for parameter in document["parameters"]
        if parameter["attribute"].split("[")[0].endswith(("_min", "_max"))
    }


@pytest.mark.parametrize(
    ("held_on", "holder"), [("Global", "global"), ("Node", "region1")], ids=["global", "node"]
)
def test_a_fix_writes_a_bound_held_above_the_techs_there_when_one_value_holds_every_optimum(
    build_solve_request: Any, held_on: str, holder: str
) -> None:
    # Arrange
    request = build_solve_request(
        _build_shared_bound_network(held_on, demand=20.0), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        (held_on, holder, "flow_cap_max"): 20.0,
        ("TechNode", "ccgt@region1", "flow_cap_min"): 20.0,
        ("TechNode", "demand_power@region1", "flow_cap_min"): 20.0,
    }


@pytest.mark.parametrize("held_on", ["Global", "Node"])
def test_a_fix_is_refused_when_a_bound_held_above_the_techs_cannot_hold_every_optimum(
    build_solve_request: Any, held_on: str
) -> None:
    # Arrange
    request = build_solve_request(
        _build_shared_bound_network(held_on, demand=25.0), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert held_on in str(raised.value)
    assert "flow_cap_max" in str(raised.value)


def _build_unit_supply(math: str | None, tech: dict[str, Any], units: float | None) -> NetworkModel:
    optima = [_constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 20.0)]
    if units is not None:
        optima.append(_constant("TechNode", "ccgt@region1", "purchased_units", units))
    return _build_solved_network(
        [
            {"component_type": "Global", "name": "global", **({"math": math} if math else {})},
            {"component_type": "Node", "name": "region1"},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
                **tech,
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
        ],
        optima,
    )


@pytest.mark.parametrize(
    ("tech", "units", "reason"),
    [
        ({"cap_method": "integer", "flow_cap_per_unit": 10.0}, 2.0, "integer units"),
        ({"cap_method": "integer"}, None, "integer units"),
        ({"flow_cap_per_unit": 10.0}, None, "flow_cap_per_unit"),
    ],
    ids=["integer-units-bought", "integer-cap-method", "per-unit-under-milp"],
)
def test_a_fix_is_refused_for_a_tech_whose_bounds_the_milp_maths_scales_or_refuses(
    build_solve_request: Any, tech: dict[str, Any], units: float | None, reason: str
) -> None:
    # Arrange
    request = build_solve_request(
        _build_unit_supply("milp: null\n", tech, units), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "'ccgt'" in str(raised.value)
    assert reason in str(raised.value)


def test_a_fix_bounds_a_continuous_tech_holding_a_capacity_per_unit_without_milp(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(
        _build_unit_supply(None, {"flow_cap_per_unit": 10.0}, None), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("TechNode", "ccgt@region1", "flow_cap_min"): 20.0,
        ("TechNode", "ccgt@region1", "flow_cap_max"): 20.0,
    }


def _build_solved_line(region1: float, region2: float, **ac: Any) -> NetworkModel:
    return _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1"},
            {"component_type": "Node", "name": "region2"},
            {
                "component_type": "Tech",
                "name": "ac",
                "base_tech": "transmission",
                "carrier_in[carriers=power]": True,
                "carrier_out[carriers=power]": True,
                "link_from": "region1",
                "link_to": "region2",
                **ac,
            },
        ],
        [
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region1]", region1),
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region2]", region2),
        ],
    )


@pytest.mark.parametrize("ac", [{}, {"flow_cap_max": 500.0}], ids=["unnamed", "named"])
def test_a_fix_is_refused_when_a_transmission_tech_s_ends_differ_without_naming_nodes(
    build_solve_request: Any, ac: dict[str, Any]
) -> None:
    # Arrange
    request = build_solve_request(_build_solved_line(0.0, 10.0, **ac), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "tech 'ac' has optimal capacities that differ between its two ends" in str(raised.value)
    assert "dimensions they differ in" not in str(raised.value)


def test_a_fix_bounds_the_ends_of_a_line_that_differ_by_rounding_alone_at_the_larger(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(
        _build_solved_line(1000.0, 1000.0000000003), method=FIX_CAPACITIES
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("Tech", "ac", "flow_cap_min"): 1000.0000000003,
        ("Tech", "ac", "flow_cap_max"): 1000.0000000003,
    }


def _build_two_node_conversion(region2: dict[str, Any]) -> NetworkModel:
    """region1 holds a scalar flow_cap_max over a gas plant; at region2 a boiler's gas and
    heat capacities differ."""
    return _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", "flow_cap_max": 500.0},
            {"component_type": "Node", "name": "region2", **region2},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=gas]": True,
            },
            {
                "component_type": "Tech",
                "name": "boiler",
                "base_tech": "conversion",
                "carrier_in[carriers=gas]": True,
                "carrier_out[carriers=heat]": True,
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
            {
                "component_type": "TechNode",
                "name": "boiler@region2",
                "tech": "boiler",
                "node": "region2",
            },
        ],
        [
            _constant("TechNode", "ccgt@region1", "flow_cap[carriers=gas]", 20.0),
            _constant("TechNode", "boiler@region2", "flow_cap[carriers=gas]", 20.0),
            _constant("TechNode", "boiler@region2", "flow_cap[carriers=heat]", 10.0),
        ],
    )


@pytest.mark.parametrize(
    "region2",
    [
        {"flow_cap_max[carriers=gas]": 500.0, "flow_cap_max[carriers=heat]": 500.0},
        {},
    ],
    ids=["spelt-by-carrier", "held-on-one-node-only"],
)
def test_a_fix_spells_a_node_bound_as_that_node_holds_it_or_by_its_own_optima(
    build_solve_request: Any, region2: dict[str, Any]
) -> None:
    # Arrange
    request = build_solve_request(_build_two_node_conversion(region2), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    maxima = {
        key: value
        for key, value in _list_bounds(_read_topology(written)).items()
        if key[0] == "Node"
    }
    assert maxima == {
        ("Node", "region1", "flow_cap_max"): 20.0,
        ("Node", "region2", "flow_cap_max[carriers=gas]"): 20.0,
        ("Node", "region2", "flow_cap_max[carriers=heat]"): 10.0,
    }


def test_a_ticked_plan_whose_maximum_already_holds_the_optimum_writes_the_minimum_alone(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_tiny_plan(ccgt={"flow_cap_max": 20.0}, demand=[10.0, 20.0])
    request = build_solve_request(model, {FIX_CAPACITIES: True})
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    document = _read_topology(written)
    bounds = _list_bounds(document)
    assert bounds[("TechNode", "ccgt@region1", "flow_cap_min")] == 20.0
    assert ("TechNode", "ccgt@region1", "flow_cap_max") not in bounds
    assert document["metadata"][build_fix_applied_key(FIX_CAPACITIES)] == "capacities"


def test_a_ticked_plan_fixes_a_capacity_below_the_zero_threshold_at_its_solved_value(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_tiny_plan(demand=[1e-4, 2e-4])
    request = build_solve_request(model, {FIX_CAPACITIES: True, "zero_threshold": 1e-3})
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    document = _read_topology(written)
    ccgt = _read_constants(document, "ccgt@region1")
    assert ccgt.get("flow_cap[carriers=power]", 0.0) == 0.0
    assert ccgt["flow_cap_min"] == pytest.approx(2e-4)
    assert ccgt["flow_cap_max"] == pytest.approx(2e-4)


def test_a_capacity_per_unit_held_on_another_node_leaves_a_tech_fixable(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_solved_network(
        [
            {"component_type": "Global", "name": "global", "math": "milp: null\n"},
            {"component_type": "Node", "name": "region1"},
            {"component_type": "Node", "name": "region2", "flow_cap_per_unit": 10.0},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
        ],
        [_constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 20.0)],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("TechNode", "ccgt@region1", "flow_cap_min"): 20.0,
        ("TechNode", "ccgt@region1", "flow_cap_max"): 20.0,
    }


def _build_tiny_plan(
    *,
    demand: list[float],
    ccgt: dict[str, Any] | None = None,
    demand_bounds: dict[str, Any] | None = None,
    spare: dict[str, Any] | None = None,
) -> NetworkModel:
    """A gas plant whose capacity costs, serving one demand at one node, and with ``spare``
    a second plant held to it."""
    spares: list[dict[str, Any]] = (
        []
        if spare is None
        else [
            {
                "component_type": "Tech",
                "name": "spare",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {
                "component_type": "TechNode",
                "name": "spare@region1",
                "tech": "spare",
                "node": "region1",
                **spare,
            },
        ]
    )
    return NetworkModel.model_validate(
        {
            "name": "tiny",
            "framework_name": "calliope",
            "timesteps": ["2005-01-01 00:00", "2005-01-01 01:00"],
            "components": [
                {"component_type": "Global", "name": "global"},
                {"component_type": "Node", "name": "region1"},
                {
                    "component_type": "Tech",
                    "name": "ccgt",
                    "base_tech": "supply",
                    "carrier_out[carriers=power]": True,
                    "lifetime": 25.0,
                    "cost_flow_cap[costs=monetary]": 1.0,
                    "cost_interest_rate[costs=monetary]": 0.1,
                },
                {
                    "component_type": "Tech",
                    "name": "demand_power",
                    "base_tech": "demand",
                    "carrier_in[carriers=power]": True,
                },
                {
                    "component_type": "TechNode",
                    "name": "ccgt@region1",
                    "tech": "ccgt",
                    "node": "region1",
                    **(ccgt or {}),
                },
                {
                    "component_type": "TechNode",
                    "name": "demand_power@region1",
                    "tech": "demand_power",
                    "node": "region1",
                    "sink_use_equals": demand,
                    **(demand_bounds or {}),
                },
                *spares,
            ],
        }
    )


def _build_held_supply(held: dict[str, float]) -> list[dict[str, Any]]:
    return [
        {"component_type": "Global", "name": "global"},
        {"component_type": "Node", "name": "region1"},
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "carrier_out[carriers=power]": True,
        },
        {
            "component_type": "TechNode",
            "name": "ccgt@region1",
            "tech": "ccgt",
            "node": "region1",
            "source_cap_min": 30.0,
            "source_cap_max": 30.0,
            **held,
        },
    ]


def _apply_bounds(components: list[dict[str, Any]], document: dict[str, Any]) -> NetworkModel:
    """The version the fix leaves: each bound it wrote laid over the component it names."""
    by_name = {component["name"]: component for component in components}
    for parameter in document["parameters"]:
        by_name[parameter["component_name"]][parameter["attribute"]] = parameter["values"][0]
    return _build_solved_network(components, [])


@pytest.mark.parametrize(
    ("held", "optimum", "written"),
    [
        ({"flow_cap_max": 20.0}, 19.9999999, {"flow_cap_min": 20.0}),
        (
            {"flow_cap_min": 100.0, "flow_cap_max": 200.0},
            100.00005,
            {"flow_cap_min": 100.00005, "flow_cap_max": 100.00005},
        ),
        ({}, 3e-7, {"flow_cap_min": 3e-7, "flow_cap_max": 3e-7}),
    ],
    ids=["near-the-maximum", "near-the-minimum", "near-the-default-minimum"],
)
def test_a_fix_bounds_an_optimum_near_a_held_bound_at_the_larger_of_the_two(
    build_solve_request: Any, held: dict[str, float], optimum: float, written: dict[str, float]
) -> None:
    # Arrange
    components = _build_held_supply(held)
    model = _build_solved_network(
        components,
        [_constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", optimum)],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    document = _read_topology(solver.solve(request))

    # Assert
    assert _list_bounds(document) == {
        ("TechNode", "ccgt@region1", name): value for name, value in written.items()
    }
    fixed = _apply_bounds(components, document)
    assert is_every_capacity_fixed(fixed)
    ccgt = next(component for component in fixed.components if component.name == "ccgt@region1")
    capacity = ccgt.find_value("flow_cap_max")
    assert isinstance(capacity, float)
    assert capacity >= optimum


def _build_three_at_a_node(optima: list[float]) -> NetworkModel:
    techs = ("a", "b", "c")
    return _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", "flow_cap_max": 500.0},
            *(
                {
                    "component_type": "Tech",
                    "name": tech,
                    "base_tech": "supply",
                    "carrier_out[carriers=power]": True,
                }
                for tech in techs
            ),
            *(
                {
                    "component_type": "TechNode",
                    "name": f"{tech}@region1",
                    "tech": tech,
                    "node": "region1",
                }
                for tech in techs
            ),
        ],
        [
            _constant("TechNode", f"{tech}@region1", "flow_cap[carriers=power]", value)
            for tech, value in zip(techs, optima, strict=True)
        ],
    )


@pytest.mark.parametrize(
    "optima",
    [[100.0, 100.00009, 100.00018], [100.00018, 100.00009, 100.0]],
    ids=["ascending", "descending"],
)
def test_a_node_bound_is_refused_whichever_order_holds_optima_further_apart_than_rounding(
    build_solve_request: Any, optima: list[float]
) -> None:
    # Arrange
    request = build_solve_request(_build_three_at_a_node(optima), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert "Node 'region1'" in str(raised.value)


def test_a_fix_bounds_an_unused_line_whose_ends_differ_by_rounding_near_zero_at_the_larger(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(_build_solved_line(0.0, 3e-9), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("Tech", "ac", "flow_cap_min"): 3e-9,
        ("Tech", "ac", "flow_cap_max"): 3e-9,
    }


def test_a_ticked_plan_on_capacities_bounded_by_default_and_held_values_records_no_fix(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_tiny_plan(
        ccgt={
            "flow_cap_min": 20.0,
            "flow_cap_max": 20.0,
            "source_cap_min": 50.0,
            "source_cap_max": 50.0,
        },
        demand=[10.0, 20.0],
        demand_bounds={"flow_cap_min": 20.0, "flow_cap_max": 20.0},
        spare={"flow_cap_max": 0.0, "source_cap_max": 0.0},
    )
    request = build_solve_request(model, {FIX_CAPACITIES: True})
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    document = _read_topology(solver.solve(request))

    # Assert
    assert _list_bounds(document) == {}
    assert build_fix_applied_key(FIX_CAPACITIES) not in document["metadata"]


def test_a_node_bound_a_node_does_not_hold_is_refused_as_held_on_nodes(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", "flow_cap_max": 500.0},
            {"component_type": "Node", "name": "region2"},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {
                "component_type": "Tech",
                "name": "demand_power",
                "base_tech": "demand",
                "carrier_in[carriers=power]": True,
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region2",
                "tech": "ccgt",
                "node": "region2",
            },
            {
                "component_type": "TechNode",
                "name": "demand_power@region2",
                "tech": "demand_power",
                "node": "region2",
            },
        ],
        [
            _constant("TechNode", "ccgt@region2", "flow_cap[carriers=power]", 20.0),
            _constant("TechNode", "demand_power@region2", "flow_cap[carriers=power]", 25.0),
        ],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert "flow_cap_max is held on Nodes" in str(raised.value)
    assert "'region2'" in str(raised.value)
    assert "held on the Node 'region2'" not in str(raised.value)


def test_a_fix_under_milp_bounds_a_capacity_whose_family_holds_no_capacity_per_unit(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(
        _build_unit_supply("milp: null\n", {"storage_cap_per_unit": 10.0}, None),
        method=FIX_CAPACITIES,
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("TechNode", "ccgt@region1", "flow_cap_min"): 20.0,
        ("TechNode", "ccgt@region1", "flow_cap_max"): 20.0,
    }


def test_a_symmetric_line_between_nodes_that_hold_its_bounds_takes_one_value_at_both_ends(
    build_solve_request: Any,
) -> None:
    # Arrange
    bounds = {"flow_cap_min": 0.0, "flow_cap_max": 500.0}
    model = _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", **bounds},
            {"component_type": "Node", "name": "region2", **bounds},
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {
                "component_type": "Tech",
                "name": "demand_power",
                "base_tech": "demand",
                "carrier_in[carriers=power]": True,
            },
            {
                "component_type": "Tech",
                "name": "ac",
                "base_tech": "transmission",
                "carrier_in[carriers=power]": True,
                "carrier_out[carriers=power]": True,
                "link_from": "region1",
                "link_to": "region2",
            },
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
            {
                "component_type": "TechNode",
                "name": "demand_power@region2",
                "tech": "demand_power",
                "node": "region2",
            },
        ],
        [
            _constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 100.00005),
            _constant("TechNode", "demand_power@region2", "flow_cap[carriers=power]", 100.0),
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region1]", 100.00005),
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region2]", 100.0),
        ],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("Node", node, f"flow_cap_{bound}"): 100.00005
        for node in ("region1", "region2")
        for bound in ("min", "max")
    }


@pytest.mark.parametrize("region1", [{}, {"area_use_max": float("inf")}], ids=["none", "inf"])
def test_a_fix_is_refused_when_an_area_bound_on_a_node_would_size_a_tech_with_no_area(
    build_solve_request: Any, region1: dict[str, float]
) -> None:
    # Arrange
    model = _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", **region1},
            {"component_type": "Node", "name": "region2", "area_use_max": 100.0},
            {
                "component_type": "Tech",
                "name": "pv",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
                "area_use_per_flow_cap": 0.1,
            },
            {
                "component_type": "Tech",
                "name": "ccgt",
                "base_tech": "supply",
                "carrier_out[carriers=power]": True,
            },
            {"component_type": "TechNode", "name": "pv@region1", "tech": "pv", "node": "region1"},
            {
                "component_type": "TechNode",
                "name": "ccgt@region1",
                "tech": "ccgt",
                "node": "region1",
            },
        ],
        [
            _constant("TechNode", "pv@region1", "flow_cap[carriers=power]", 50.0),
            _constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 30.0),
            _constant("TechNode", "pv@region1", "area_use", 5.0),
        ],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "area_use_max" in str(raised.value)
    assert "'ccgt'" in str(raised.value)


def test_a_fix_leaves_area_bounds_each_end_node_already_fixes_for_a_line(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", "area_use_min": 1.0, "area_use_max": 1.0},
            {
                "component_type": "Node",
                "name": "region2",
                "area_use_min": 1.0000005,
                "area_use_max": 1.0000005,
            },
            {
                "component_type": "Tech",
                "name": "ac",
                "base_tech": "transmission",
                "carrier_in[carriers=power]": True,
                "carrier_out[carriers=power]": True,
                "link_from": "region1",
                "link_to": "region2",
            },
        ],
        [
            _constant("Tech", "ac", "area_use[nodes=region1]", 1.0),
            _constant("Tech", "ac", "area_use[nodes=region2]", 1.0000005),
        ],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {}


def test_a_fix_under_milp_bounds_a_capacity_whose_capacity_per_unit_is_infinite(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(
        _build_unit_supply("milp: null\n", {"flow_cap_per_unit": float("inf")}, None),
        method=FIX_CAPACITIES,
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    written = solver.solve(request)

    # Assert
    assert _list_bounds(_read_topology(written)) == {
        ("TechNode", "ccgt@region1", "flow_cap_min"): 20.0,
        ("TechNode", "ccgt@region1", "flow_cap_max"): 20.0,
    }


@pytest.mark.parametrize("held_on", ["Global", "Node"])
def test_a_fix_is_refused_where_a_bound_above_the_techs_is_held_under_two_spellings(
    build_solve_request: Any, held_on: str
) -> None:
    # Arrange
    spellings = {"flow_cap_max": 1000.0, "flow_cap_max[carriers=power]": 500.0}
    request = build_solve_request(
        _build_solved_network(
            [
                {
                    "component_type": "Global",
                    "name": "global",
                    **(spellings if held_on == "Global" else {}),
                },
                {
                    "component_type": "Node",
                    "name": "region1",
                    **(spellings if held_on == "Node" else {}),
                },
                {
                    "component_type": "Tech",
                    "name": "ccgt",
                    "base_tech": "supply",
                    "carrier_out[carriers=power]": True,
                },
                {
                    "component_type": "TechNode",
                    "name": "ccgt@region1",
                    "tech": "ccgt",
                    "node": "region1",
                },
            ],
            [_constant("TechNode", "ccgt@region1", "flow_cap[carriers=power]", 20.0)],
        ),
        method=FIX_CAPACITIES,
    )
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    with pytest.raises(SolveError) as raised:
        solver.solve(request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "flow_cap_max" in str(raised.value)
    assert "more than one spelling" in str(raised.value)


def _build_line_between(
    region1: dict[str, float], region2: dict[str, float], optima: list[dict[str, Any]]
) -> NetworkModel:
    return _build_solved_network(
        [
            {"component_type": "Global", "name": "global"},
            {"component_type": "Node", "name": "region1", **region1},
            {"component_type": "Node", "name": "region2", **region2},
            {
                "component_type": "Tech",
                "name": "ac",
                "base_tech": "transmission",
                "carrier_in[carriers=power]": True,
                "carrier_out[carriers=power]": True,
                "link_from": "region1",
                "link_to": "region2",
            },
        ],
        optima,
    )


@pytest.mark.parametrize(
    ("region2_area", "refused"), [(None, True), (5.0, False)], ids=["one-end", "both-ends"]
)
def test_a_fix_is_refused_when_an_area_bound_on_a_line_would_size_an_end_with_no_area(
    build_solve_request: Any, region2_area: float | None, refused: bool
) -> None:
    # Arrange
    optima = [_constant("Tech", "ac", "area_use[nodes=region1]", 5.0)]
    if region2_area is not None:
        optima.append(_constant("Tech", "ac", "area_use[nodes=region2]", region2_area))
    request = build_solve_request(_build_line_between({}, {}, optima), method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    try:
        written: Any = solver.solve(request)
    except SolveError as error:
        written = error

    # Assert
    if refused:
        assert isinstance(written, SolveError)
        assert "area_use_min" in str(written)
        assert "'ac'" in str(written)
    else:
        assert _list_bounds(_read_topology(written)) == {
            ("Tech", "ac", "area_use_min"): 5.0,
            ("Tech", "ac", "area_use_max"): 5.0,
        }


def test_a_line_whose_ends_are_equal_within_rounding_is_never_fixed_at_two_values(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_line_between(
        {"flow_cap_min": 0.0, "flow_cap_max": 100.00009},
        {"flow_cap_min": 0.0, "flow_cap_max": 500.0},
        [
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region1]", 100.0),
            _constant("Tech", "ac", "flow_cap[carriers=power,nodes=region2]", 99.99995),
        ],
    )
    request = build_solve_request(model, method=FIX_CAPACITIES)
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Act
    try:
        bounds = _list_bounds(_read_topology(solver.solve(request)))
    except SolveError as refused:
        bounds = {}
        assert "differ by more than rounding" in str(refused)

    # Assert
    if bounds:
        held = {"region1": 100.00009, "region2": 500.0}
        written = {key[1]: value for key, value in bounds.items() if key[2] == "flow_cap_max"}
        effective = {**held, **written}
        assert effective["region1"] == effective["region2"], effective
