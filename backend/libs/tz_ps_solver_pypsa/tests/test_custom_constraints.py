from __future__ import annotations

import importlib.util
import json
import math
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    NetworkModel,
    ObjectKey,
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
)
from tz_ps_ports import NetworkHandover, SolveError, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa._custom_constraints import add_compiled_constraints, compile_constraints
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

_TIMESTEPS = ("t0", "t1", "t2")

_VIC_LOAD = (50.0, 80.0, 60.0)

_SA_LOAD = (30.0, 40.0, 20.0)

_BATTERY_RATIO = (
    'sum(Link[carrier="battery charger", bus="VIC"].p_nom) == '
    '0.95 * sum(Link[carrier="battery discharger", bus="VIC battery"].p_nom)'
)

_WIND_SHARE = 'sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)'


def _request_for(model: NetworkModel) -> SolveRequest:
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    return SolveRequest(
        "run-1",
        {},
        source,
        NetworkHandover(
            store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
        ),
        method="optimize",
    )


def _solve(model: NetworkModel) -> NetworkHandover:
    return PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore())).solve(
        _request_for(model)
    )


def _topology_of(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _whole_horizon_output(
    handover: NetworkHandover, component_type: str, name: str, attribute: str
) -> float:
    for parameter in _topology_of(handover)["parameters"]:
        if (
            parameter["component_type"],
            parameter["component_name"],
            parameter["attribute"],
        ) == (component_type, name, attribute):
            return float(parameter["values"][0])
    raise AssertionError(f"no {component_type}.{attribute} of {name!r} in the output")


def _series_of(
    handover: NetworkHandover, component_type: str, attribute: str, name: str
) -> list[float]:
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT value FROM read_parquet('handover://series') WHERE component_type = ? "
            "AND attribute = ? AND component_name = ? ORDER BY timestep_index",
            [component_type, attribute, name],
        ).fetchall()
    return [float(value) for (value,) in found]


def _battery_ratio(handover: NetworkHandover) -> float:
    charger = _whole_horizon_output(handover, "Link", "vic_charger", "p_nom_opt")
    discharger = _whole_horizon_output(handover, "Link", "vic_discharger", "p_nom_opt")
    assert discharger > 1.0, discharger
    return charger / discharger


def _wind_share(handover: NetworkHandover) -> float:
    wind = sum(_series_of(handover, "Generator", "p", "vic_wind"))
    return wind / (sum(_VIC_LOAD) + sum(_SA_LOAD))


def _metadata(handover: NetworkHandover) -> dict[str, Any]:
    metadata: dict[str, Any] = _topology_of(handover)["metadata"]
    return metadata


@requires_pypsa
def test_without_the_constraints_the_network_breaks_both(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    written = _solve(build_three_node_network())

    # Assert
    assert _battery_ratio(written) != pytest.approx(0.95, abs=1e-3)
    assert _wind_share(written) < 0.29


@requires_pypsa
def test_the_battery_ratio_holds_in_the_capacities_chosen(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    written = _solve(build_three_node_network(("battery_ratio", _BATTERY_RATIO)))

    # Assert
    assert _battery_ratio(written) == pytest.approx(0.95, abs=1e-6)


@requires_pypsa
def test_the_wind_share_holds_in_the_energy_dispatched(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    written = _solve(build_three_node_network(("wind_share", _WIND_SHARE)))

    # Assert
    assert _wind_share(written) == pytest.approx(0.3, abs=1e-6)


@requires_pypsa
def test_a_binding_constraint_reports_its_dual_and_that_it_binds(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    metadata = _metadata(_solve(build_three_node_network(("wind_share", _WIND_SHARE))))

    # Assert
    assert metadata[build_constraint_binding_key("wind_share")] is True
    assert metadata[build_constraint_dual_key("wind_share")] > 1.0


@requires_pypsa
def test_the_objective_and_duals_are_those_an_lp_file_solve_gives(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    model = build_three_node_network(("battery_ratio", _BATTERY_RATIO), ("wind_share", _WIND_SHARE))
    network = build_pypsa_network(model)
    compiled = compile_constraints(model, model.constraints)
    network.optimize(
        include_objective_constant=False,
        io_api="lp",
        extra_functionality=lambda solved, snapshots: add_compiled_constraints(
            solved, snapshots, compiled
        ),
    )
    expected = {
        build_constraint_dual_key(constraint.name): float(
            network.model.constraints[constraint.model_name].dual.item()
        )
        for constraint in compiled.constraints
    } | {OBJECTIVE: network.objective}

    # Act
    metadata = _metadata(_solve(model))

    # Assert
    assert {key: metadata[key] for key in expected} == pytest.approx(expected, rel=1e-9)


@requires_pypsa
def test_a_slack_constraint_reports_a_zero_dual_and_that_it_does_not_bind(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    loose = ("loose", "sum(Generator.p_nom) <= 100000")

    # Act
    metadata = _metadata(_solve(build_three_node_network(loose)))

    # Assert
    assert metadata[build_constraint_binding_key("loose")] is False
    assert metadata[build_constraint_dual_key("loose")] == pytest.approx(0.0, abs=1e-9)


@requires_pypsa
def test_a_single_row_cap_reports_its_value_and_the_room_below_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    loose = ("loose", 'sum(Generator[carrier="solar"].p_nom) <= 100000')

    # Act
    written = _solve(build_three_node_network(loose))

    # Assert
    solar = _whole_horizon_output(written, "Generator", "sa_solar", "p_nom_opt")
    assert solar > 100.0
    metadata = _metadata(written)
    assert metadata[build_constraint_value_key("loose")] == pytest.approx(solar, abs=1e-6)
    assert metadata[build_constraint_slack_key("loose")] == pytest.approx(100000 - solar, abs=1e-6)


@requires_pypsa
def test_a_single_row_floor_reports_the_room_above_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    floor = ("floor", 'sum(Generator[carrier="solar"].p_nom) >= 10')

    # Act
    written = _solve(build_three_node_network(floor))

    # Assert
    solar = _whole_horizon_output(written, "Generator", "sa_solar", "p_nom_opt")
    slack = _metadata(written)[build_constraint_slack_key("floor")]
    assert slack == pytest.approx(solar - 10, abs=1e-6)
    assert slack > 100.0


_GAS_LIMITS = (
    {
        "component_type": "GlobalConstraint",
        "name": "gas_floor",
        "type": "tech_capacity_expansion_limit",
        "carrier_attribute": "gas",
        "sense": ">=",
        "constant": 10.0,
    },
    {
        "component_type": "GlobalConstraint",
        "name": "gas_room",
        "type": "tech_capacity_expansion_limit",
        "carrier_attribute": "gas",
        "sense": "<=",
        "constant": 100000.0,
    },
)


@requires_pypsa
def test_a_global_constraint_reports_its_value_slack_dual_and_binding(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    written = _solve(build_three_node_network(extra=_GAS_LIMITS))

    # Assert
    metadata = _metadata(written)
    gas = _whole_horizon_output(written, "Generator", "vic_gas", "p_nom_opt")
    assert gas == pytest.approx(10.0, abs=1e-6)
    assert metadata[build_constraint_value_key("gas_floor", is_global=True)] == pytest.approx(10.0)
    assert metadata[build_constraint_slack_key("gas_floor", is_global=True)] == pytest.approx(
        0.0, abs=1e-6
    )
    assert metadata[build_constraint_binding_key("gas_floor", is_global=True)] is True
    assert metadata[build_constraint_dual_key("gas_floor", is_global=True)] > 0.0
    assert metadata[build_constraint_slack_key("gas_room", is_global=True)] == pytest.approx(
        100000.0 - gas, abs=1e-6
    )
    assert metadata[build_constraint_binding_key("gas_room", is_global=True)] is False
    assert build_constraint_value_key("gas_floor") not in metadata


@requires_pypsa
def test_every_constraint_is_reported_by_its_own_name(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    metadata = _metadata(
        _solve(
            build_three_node_network(("battery_ratio", _BATTERY_RATIO), ("wind_share", _WIND_SHARE))
        )
    )

    # Assert
    assert {
        name
        for name in ("battery_ratio", "wind_share")
        if build_constraint_binding_key(name) in metadata
        and build_constraint_dual_key(name) in metadata
    } == {"battery_ratio", "wind_share"}


@requires_pypsa
def test_a_fixed_capacity_counts_as_a_constant(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """sa_gas is fixed at 200, so the gas capacity built at VIC is pushed to 50."""
    # Arrange
    gas = ("gas", 'sum(Generator[carrier="gas"].p_nom) >= 250')

    # Act
    written = _solve(build_three_node_network(gas))

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_gas", "p_nom_opt") == pytest.approx(
        50.0, abs=1e-6
    )


@requires_pypsa
def test_a_links_far_end_counts_its_flow_after_the_efficiency(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """The discharger delivers 0.9 of what it draws, so delivering at most 18 draws at most
    20, which the cheap wind at t0 makes it draw."""
    # Arrange
    delivered = ("delivered", 'sum(Link[name="vic_discharger"].p1) >= -18')

    # Act
    written = _solve(build_three_node_network(delivered))

    # Assert
    assert sum(_series_of(written, "Link", "p0", "vic_discharger")) == pytest.approx(20.0, abs=1e-6)


_TIE_LINE = {
    "component_type": "Line",
    "name": "tie",
    "bus0": "VIC",
    "bus1": "SA",
    "s_nom": 100.0,
    "x": 0.01,
}

_TIE_TRANSFORMER = {
    "component_type": "Transformer",
    "name": "tie",
    "bus0": "VIC",
    "bus1": "SA",
    "s_nom": 100.0,
    "x": 0.01,
}


def _build_tied_network(tie: dict[str, Any], *constraints: tuple[str, str]) -> NetworkModel:
    """Without the vic_sa link: once another snapshot pays for its capacity, a snapshot's
    flow splits between it and the tie at no cost, so the tie's flow has no one optimum."""
    components = [
        component for component in build_three_node_components() if component["name"] != "vic_sa"
    ]
    return NetworkModel.model_validate(
        {
            "name": "three-node",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": list(THREE_NODE_TIMESTEPS),
            "components": [*components, tie],
            "constraints": [
                {"name": name, "expression": expression} for name, expression in constraints
            ],
        }
    )


@requires_pypsa
@pytest.mark.parametrize("tie", [_TIE_LINE, _TIE_TRANSFORMER], ids=["line", "transformer"])
@pytest.mark.parametrize(
    ("attribute", "bound"), [("p0", "<= 5"), ("p1", ">= -5")], ids=["near end", "far end"]
)
def test_a_branch_flow_is_held_at_every_snapshot(
    tie: dict[str, Any], attribute: str, bound: str
) -> None:
    """The cheaper VIC gas feeds SA through the tie, so unconstrained its flow exceeds 5 at
    some snapshot; p1 is minus p0 on a lossless branch, so both bounds hold p0 to 5."""
    # Arrange
    kind = tie["component_type"]
    unconstrained = _series_of(_solve(_build_tied_network(tie)), kind, "p0", "tie")
    flow = ("flow", f'sum({kind}[bus0="VIC"].{attribute}, over=components) {bound}')

    # Act
    written = _solve(_build_tied_network(tie, flow))

    # Assert
    assert max(unconstrained) > 5.0 + 1e-6
    assert max(_series_of(written, kind, "p0", "tie")) == pytest.approx(5.0, abs=1e-6)


@requires_pypsa
@pytest.mark.parametrize(
    ("attribute", "bound"), [("p0", ">= -5"), ("p1", "<= 5")], ids=["near end", "far end"]
)
def test_a_line_flow_is_held_with_its_losses(
    build_three_node_network: Callable[..., NetworkModel], attribute: str, bound: str
) -> None:
    """Unconstrained, the tie carries about 9.8 from SA to VIC at one snapshot."""
    # Arrange
    # The buses keep v_nom 1. With s_nom 10 the first of two tangents sits at a flow of 5,
    # where the loss is r × 25, 0.1 MW.
    lossy = {**_TIE_LINE, "s_nom": 10.0, "r": 0.004}
    flow = ("flow", f'sum(Line[bus0="VIC"].{attribute}, over=components) {bound}')
    request = replace(
        _request_for(build_three_node_network(flow, extra=(lossy,))),
        params={"transmission_losses": 2},
    )

    # Act
    written = PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore())).solve(request)

    # Assert
    near = _series_of(written, "Line", "p0", "tie")
    far = _series_of(written, "Line", "p1", "tie")
    assert max(p0 + p1 for p0, p1 in zip(near, far, strict=True)) > 1e-6
    reported = [-p0 for p0 in near] if attribute == "p0" else far
    assert max(reported) == pytest.approx(5.0, abs=1e-6)


@requires_pypsa
def test_an_inactive_component_is_left_out(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    idle_wind = {
        "component_type": "Generator",
        "name": "idle_wind",
        "bus": "VIC",
        "carrier": "wind",
        "p_nom_extendable": True,
        "active": False,
    }
    model = build_three_node_network(
        ("wind_floor", 'sum(Generator[carrier="wind"].p_nom) >= 10'), extra=(idle_wind,)
    )

    # Act
    written = _solve(model)

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_wind", "p_nom_opt") == pytest.approx(
        10.0, abs=1e-6
    )


@requires_pypsa
def test_a_constraint_of_constants_alone_fails_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    fixed = ("fixed_only", 'sum(Load.p_set) + sum(Generator[name="sa_gas"].p_nom) >= 10')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(fixed))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "fixed_only" in (raised.value.detail or "")


@requires_pypsa
def test_an_input_with_no_value_at_a_timestep_fails_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    peaker = {
        "component_type": "Generator",
        "name": "vic_peaker",
        "bus": "VIC",
        "p_nom": 10.0,
        "p_set": [1.0, math.nan, 1.0],
    }
    gap = ("gap", 'sum(Generator[carrier="wind"].p) <= 1000 + sum(Generator["vic_peaker"].p_set)')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(gap, extra=(peaker,)))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `gap` cannot be held: Generator `vic_peaker` has no p_set at "
        "timestep `t1`."
    )


@requires_pypsa
def test_an_input_held_as_a_whole_series_solves(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    peaker = {
        "component_type": "Generator",
        "name": "vic_peaker",
        "bus": "VIC",
        "p_nom": 10.0,
        "p_set": [1.0, 2.0, 1.0],
    }
    held = ("held", 'sum(Generator[carrier="wind"].p) <= 1000 + sum(Generator["vic_peaker"].p_set)')

    # Act
    written = _solve(build_three_node_network(held, extra=(peaker,)))

    # Assert
    assert _topology_of(written)["status"] == "succeeded"


@requires_pypsa
def test_a_quantity_that_matches_nothing_counts_as_zero(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    with_nothing = (
        "with_nothing",
        'sum(Generator[carrier="wind"].p_nom) + sum(Generator[carrier="nuclear"].p_nom) >= 10',
    )

    # Act
    written = _solve(build_three_node_network(with_nothing))

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_wind", "p_nom_opt") == pytest.approx(
        10.0, abs=1e-6
    )


@requires_pypsa
def test_dispatch_and_input_sums_are_weighted_by_the_snapshot_weightings(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """A network holds no weightings yet, so this sets them on the PyPSA network itself."""
    # Arrange
    model = build_three_node_network(("wind_share", _WIND_SHARE))
    network = build_pypsa_network(model)
    weights = [1.0, 3.0, 1.0]
    network.snapshot_weightings["generators"] = weights
    compiled = compile_constraints(model, model.constraints)

    # Act
    network.optimize(
        include_objective_constant=False,
        extra_functionality=lambda solved, snapshots: add_compiled_constraints(
            solved, snapshots, compiled
        ),
    )

    # Assert
    wind = sum(
        weight * float(value)
        for weight, value in zip(weights, network.generators_t.p["vic_wind"], strict=True)
    )
    load = sum(
        weight * (vic + sa) for weight, vic, sa in zip(weights, _VIC_LOAD, _SA_LOAD, strict=True)
    )
    assert wind / load == pytest.approx(0.3, abs=1e-6)


@requires_pypsa
def test_a_milp_reports_whether_a_constraint_binds_and_no_dual(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    committable = {
        "component_type": "Generator",
        "name": "sa_peaker",
        "bus": "SA",
        "carrier": "gas",
        "p_nom": 50.0,
        "committable": True,
        "p_min_pu": 0.2,
        "marginal_cost": 80.0,
    }
    model = build_three_node_network(("wind_share", _WIND_SHARE), extra=(committable,))

    # Act
    metadata = _metadata(_solve(model))

    # Assert
    assert metadata[build_constraint_binding_key("wind_share")] is True
    assert build_constraint_dual_key("wind_share") not in metadata


@requires_pypsa
def test_terms_that_cancel_fail_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    cancelling = ("cancelling", "sum(Generator.p_nom) - sum(Generator.p_nom) <= 5")

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(cancelling))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "cancelling" in (raised.value.detail or "")


@requires_pypsa
def test_terms_that_cancel_up_to_rounding_fail_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    cancelling = (
        "rounding",
        "0.1 * sum(Generator.p_nom) + 0.2 * sum(Generator.p_nom) - 0.3 * sum(Generator.p_nom) >= 5",
    )

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(cancelling))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "rounding" in (raised.value.detail or "")


@requires_pypsa
def test_terms_on_the_same_variables_combine(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    doubled_less_one = (
        "solar_cap",
        '2 * sum(Generator[name="sa_solar"].p_nom) - sum(Generator[name="sa_solar"].p_nom) <= 5',
    )

    # Act
    written = _solve(build_three_node_network(doubled_less_one))

    # Assert
    assert _whole_horizon_output(written, "Generator", "sa_solar", "p_nom_opt") == pytest.approx(
        5.0, abs=1e-6
    )


@requires_pypsa
def test_a_binding_upper_cap_reports_a_negative_dual(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    cap = ("solar_cap", 'sum(Generator[name="sa_solar"].p_nom) <= 5')

    # Act
    metadata = _metadata(_solve(build_three_node_network(cap)))

    # Assert
    assert metadata[build_constraint_binding_key("solar_cap")] is True
    assert metadata[build_constraint_dual_key("solar_cap")] < 0.0


@requires_pypsa
def test_a_custom_constraint_is_still_held_and_reported_with_limits_as_bounds(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    model = build_three_node_network(("wind_share", _WIND_SHARE))
    request = replace(_request_for(model), params={"limits_as_bounds": True})
    plain = _metadata(_solve(model))

    # Act
    written = PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore())).solve(request)

    # Assert
    assert _wind_share(written) == pytest.approx(0.3, abs=1e-6)
    assert _metadata(written)[build_constraint_binding_key("wind_share")] is True
    assert _metadata(written)[build_constraint_dual_key("wind_share")] == pytest.approx(
        plain[build_constraint_dual_key("wind_share")], rel=1e-6
    )


_NSW = (
    {"component_type": "Bus", "name": "NSW", "v_nom": 330.0},
    {
        "component_type": "Generator",
        "name": "nsw_gas",
        "bus": "NSW",
        "carrier": "gas",
        "p_nom_extendable": True,
        "capital_cost": 1.0,
    },
)
"""A bus with no load, whose generator the solve builds nothing of unless a constraint
asks."""


def _optimal_capacity(handover: NetworkHandover, component_type: str, name: str) -> float:
    return _whole_horizon_output(handover, component_type, name, "p_nom_opt")


@requires_pypsa
def test_the_battery_ratio_holds_with_the_one_name_shorthand(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    ratio = ("battery_ratio", 'Link["vic_charger"].p_nom == 0.95 * Link["vic_discharger"].p_nom')

    # Act
    written = _solve(build_three_node_network(ratio))

    # Assert
    assert _battery_ratio(written) == pytest.approx(0.95, abs=1e-6)


@requires_pypsa
def test_a_per_timestep_wind_share_holds_at_every_snapshot(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    share = (
        "hourly_wind",
        'sum(Generator[carrier="wind"].p, over=components) >= '
        "0.3 * sum(Load.p_set, over=components)",
    )

    # Act
    written = _solve(build_three_node_network(share))

    # Assert
    wind = _series_of(written, "Generator", "p", "vic_wind")
    loads = [vic + sa for vic, sa in zip(_VIC_LOAD, _SA_LOAD, strict=True)]
    assert [held >= 0.3 * load - 1e-6 for held, load in zip(wind, loads, strict=True)] == [
        True,
        True,
        True,
    ]


@requires_pypsa
@pytest.mark.parametrize(
    "expression",
    [
        'Generator["vic_gas"].capital_cost * Generator["vic_gas"].p_nom >= 250',
        'Generator["vic_gas"].p_nom / Generator["vic_gas"].capital_cost >= 10',
        'Generator["vic_gas"].p_nom >= min(Load["vic_load"].p_set)',
        'Generator["vic_gas"].p_nom >= mean(Load.p_set, over=components) - 10',
    ],
    ids=["a product with an input", "a division by an input", "min", "mean per timestep"],
)
def test_an_input_worked_out_before_the_model_sets_a_floor_of_50(
    build_three_node_network: Callable[..., NetworkModel], expression: str
) -> None:
    """The solve builds no gas at VIC unless a constraint asks for it."""
    # Act
    written = _solve(build_three_node_network(("gas_floor", expression)))

    # Assert
    assert _optimal_capacity(written, "Generator", "vic_gas") == pytest.approx(50.0, abs=1e-6)


@requires_pypsa
def test_a_division_by_an_input_of_zero_fails_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """A generator's marginal cost is 0 unless set, as vic_wind's is."""
    # Arrange
    by_zero = ("by_zero", 'Generator["vic_wind"].p_nom / Generator["vic_wind"].marginal_cost <= 5')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(by_zero))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `by_zero` divides by an input that is zero at `t0`."
    )


@requires_pypsa
def test_a_filter_on_an_input_that_can_hold_a_series_fails_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    capped = ("capped", "sum(Generator[p_max_pu > 0.5].p_nom) <= 250")

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(capped))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `capped` does not resolve on PyPSA: `p_max_pu` can hold a value "
        "per timestep, so it can't select components. A filter keeps or drops a whole component."
    )


@requires_pypsa
@pytest.mark.parametrize(
    "expression",
    [
        'sum(Generator[carrier like "WIND*"].p_nom) >= 10',
        'sum(Generator[carrier != "gas", carrier != "solar"].p_nom) >= 10',
        'sum(Generator[carrier not in ("gas", "solar")].p_nom) >= 10',
        "sum(Generator[capital_cost > 50].p_nom) >= 10",
    ],
    ids=["like", "not equal", "not in", "a number compared"],
)
def test_a_filter_operator_selects_the_wind_generator(
    build_three_node_network: Callable[..., NetworkModel], expression: str
) -> None:
    # Act
    written = _solve(build_three_node_network(("wind_floor", expression)))

    # Assert
    assert _optimal_capacity(written, "Generator", "vic_wind") == pytest.approx(10.0, abs=1e-6)


@requires_pypsa
@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("sum(Generator[bus.v_nom > 100].p_nom) >= 7", 7.0),
        ('Generator["nsw_gas"].p_nom >= 0.1 * Generator["nsw_gas"].bus.v_nom', 33.0),
    ],
    ids=["in a filter", "in a value"],
)
def test_a_step_through_the_bus_reads_the_bus_s_voltage(
    build_three_node_network: Callable[..., NetworkModel], expression: str, expected: float
) -> None:
    # Act
    written = _solve(build_three_node_network(("nsw", expression), extra=_NSW))

    # Assert
    assert _optimal_capacity(written, "Generator", "nsw_gas") == pytest.approx(expected, abs=1e-6)


@requires_pypsa
def test_sides_align_on_the_components_both_select(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """Only vic_wind is on both sides, so only its row holds: 0.5 of it is at least 10."""
    # Arrange
    aligned = ("aligned", 'Generator.p_nom >= 0.5 * Generator[carrier="wind"].p_nom + 10')

    # Act
    written = _solve(build_three_node_network(aligned))

    # Assert
    assert _optimal_capacity(written, "Generator", "vic_wind") == pytest.approx(20.0, abs=1e-6)


@requires_pypsa
def test_a_static_side_is_broadcast_across_every_timestep(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """The floor needs 10 at t1, where the wind blows at 0.1, so the cap of half the
    capacity at every timestep keeps t0 and t2 at no more than 50."""
    # Arrange
    floor = ("floor", 'Generator["vic_wind"].p >= 10')
    cap = ("cap", 'Generator["vic_wind"].p <= 0.5 * Generator["vic_wind"].p_nom')

    # Act
    written = _solve(build_three_node_network(floor, cap))

    # Assert
    assert max(_series_of(written, "Generator", "p", "vic_wind")) <= 50.0 + 1e-6


@requires_pypsa
def test_a_mean_over_time_is_the_weighted_sum_over_the_count(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    mean = ("mean", 'mean(Generator["vic_wind"].p, over=time) >= 10')

    # Act
    written = _solve(build_three_node_network(mean))

    # Assert
    assert sum(_series_of(written, "Generator", "p", "vic_wind")) == pytest.approx(30.0, abs=1e-6)


@requires_pypsa
def test_total_timestep_weight_is_the_sum_of_the_snapshot_weightings(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    floor = ("floor", 'sum(Generator["vic_wind"].p) >= 10 * total_timestep_weight()')

    # Act
    written = _solve(build_three_node_network(floor))

    # Assert
    assert sum(_series_of(written, "Generator", "p", "vic_wind")) == pytest.approx(30.0, abs=1e-6)


@requires_pypsa
def test_a_row_of_fixed_values_that_holds_leaves_the_others_to_bind(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """sa_gas is fixed at 200, so its row holds no variable; vic_gas's row still binds."""
    # Arrange
    floor = ("gas_floor", 'Generator[carrier="gas"].p_nom >= 100')

    # Act
    written = _solve(build_three_node_network(floor))

    # Assert
    assert _optimal_capacity(written, "Generator", "vic_gas") == pytest.approx(100.0, abs=1e-6)


@requires_pypsa
def test_a_row_of_fixed_values_that_breaks_fails_the_run_as_invalid_naming_it(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    floor = ("gas_floor", 'Generator[carrier="gas"].p_nom >= 300')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(build_three_node_network(floor))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `gas_floor` cannot hold for `sa_gas`: it holds no decision "
        "variable there, and its fixed values break it."
    )


_HOURLY_WIND = (
    "hourly_wind",
    'sum(Generator[carrier="wind"].p, over=components) >= 0.3 * sum(Load.p_set, over=components)',
)


def _solve_keeping_run_values(model: NetworkModel) -> NetworkHandover:
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    output = NetworkHandover(
        store,
        topology=ObjectKey("out/topology.json"),
        series=ObjectKey("out/series.parquet"),
        run_values=ObjectKey("out/run_values.parquet"),
    )
    return PyPSASolver(SolverDependencies(object_store=store)).solve(
        SolveRequest("run-1", {}, source, output, method="optimize")
    )


def _constraint_rows(
    handover: NetworkHandover, kind: str, name: str
) -> list[tuple[str | None, str | None, int | None, float]]:
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT component_type, component_name, timestep_index, value "
            "FROM read_parquet('handover://run_values') WHERE kind = ? AND name = ? "
            "ORDER BY component_name NULLS FIRST, timestep_index NULLS FIRST",
            [kind, name],
        ).fetchall()
    return [(held[0], held[1], held[2], float(held[3])) for held in found]


@requires_pypsa
def test_a_per_timestep_constraint_reports_a_dual_per_snapshot_and_their_total(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    rows = _constraint_rows(
        _solve_keeping_run_values(build_three_node_network(_HOURLY_WIND)), "dual", "hourly_wind"
    )

    # Assert
    assert [(held[0], held[1], held[2]) for held in rows] == [
        (None, None, None),
        (None, None, 0),
        (None, None, 1),
        (None, None, 2),
    ]
    assert rows[0][3] == pytest.approx(sum(held[3] for held in rows[1:]), abs=1e-9)
    assert max(held[3] for held in rows[1:]) > 1.0


@requires_pypsa
def test_a_per_timestep_constraint_reports_where_it_binds_and_how_often(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    written = _solve_keeping_run_values(build_three_node_network(_HOURLY_WIND))
    wind = _series_of(written, "Generator", "p", "vic_wind")
    loads = [vic + sa for vic, sa in zip(_VIC_LOAD, _SA_LOAD, strict=True)]
    expected = [
        1.0 if held == pytest.approx(0.3 * load, abs=1e-6) else 0.0
        for held, load in zip(wind, loads, strict=True)
    ]

    # Act
    rows = _constraint_rows(written, "binding", "hourly_wind")

    # Assert
    assert [held[3] for held in rows] == [sum(expected), *expected]
    assert 1.0 in expected


@requires_pypsa
def test_a_per_component_constraint_reports_each_component_s_dual(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    """sa_gas is fixed, so its row holds no variable and reports nothing."""
    # Arrange
    floor = ("gas_floor", 'Generator[carrier="gas"].p_nom >= 100')

    # Act
    rows = _constraint_rows(
        _solve_keeping_run_values(build_three_node_network(floor)), "dual", "gas_floor"
    )

    # Assert
    assert [(held[0], held[1], held[2]) for held in rows] == [("Generator", "vic_gas", None)]
    assert rows[0][3] > 1.0


@requires_pypsa
def test_a_per_component_constraint_reports_each_component_s_value_and_slack(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    floor = ("gas_floor", 'Generator[carrier="gas"].p_nom >= 100')
    written = _solve_keeping_run_values(build_three_node_network(floor))
    gas = _whole_horizon_output(written, "Generator", "vic_gas", "p_nom_opt")

    # Act
    values = _constraint_rows(written, "value", "gas_floor")
    slacks = _constraint_rows(written, "slack", "gas_floor")

    # Assert
    assert [held[:3] for held in values + slacks] == [("Generator", "vic_gas", None)] * 2
    assert values[0][3] == pytest.approx(gas, abs=1e-6)
    assert slacks[0][3] == pytest.approx(gas - 100, abs=1e-6)


@requires_pypsa
def test_a_per_timestep_constraint_reports_a_value_and_slack_per_snapshot_and_their_total(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Arrange
    written = _solve_keeping_run_values(build_three_node_network(_HOURLY_WIND))
    wind = _series_of(written, "Generator", "p", "vic_wind")
    bounds = [0.3 * (vic + sa) for vic, sa in zip(_VIC_LOAD, _SA_LOAD, strict=True)]

    # Act
    values = [held[3] for held in _constraint_rows(written, "value", "hourly_wind")]
    slacks = [held[3] for held in _constraint_rows(written, "slack", "hourly_wind")]

    # Assert
    assert values == pytest.approx([sum(wind), *wind], abs=1e-6)
    expected = [held - bound for held, bound in zip(wind, bounds, strict=True)]
    assert slacks == pytest.approx([sum(expected), *expected], abs=1e-6)


@requires_pypsa
def test_a_single_row_constraint_keeps_its_dual_in_the_metadata_alone(
    build_three_node_network: Callable[..., NetworkModel],
) -> None:
    # Act
    written = _solve_keeping_run_values(build_three_node_network(("wind_share", _WIND_SHARE)))

    # Assert
    assert _constraint_rows(written, "dual", "wind_share") == []
    assert build_constraint_dual_key("wind_share") in _metadata(written)


@requires_pypsa
def test_a_constraint_the_solver_left_no_dual_for_reports_where_it_binds_alone(
    build_three_node_network: Callable[..., NetworkModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    from linopy.constraints import Constraint

    original: Any = vars(Constraint)["dual"]

    def dual(self: Constraint) -> Any:
        if self.name.endswith("hourly_wind"):
            raise AttributeError("Underlying is optimized but does not have dual values stored.")
        return original.fget(self)

    monkeypatch.setattr(Constraint, "dual", property(dual, original.fset))

    # Act
    written = _solve_keeping_run_values(build_three_node_network(_HOURLY_WIND))

    # Assert
    assert _constraint_rows(written, "dual", "hourly_wind") == []
    assert _constraint_rows(written, "binding", "hourly_wind") != []


_DAILY_GAS = ("daily_gas", 'sum(Generator["gas"].p, over=day) <= 1600')


def _build_two_day_network(
    step_hours: int,
    *constraints: tuple[str, str],
    load: Any = None,
    days: tuple[str, str] = ("2030-01-01", "2030-01-02"),
) -> NetworkModel:
    """Two days with a load of 100 MW then 50 MW, gas at 20 and oil at 80. Each timestep
    stands for ``step_hours`` hours."""
    per_day = 24 // step_hours
    timesteps = [f"{day} {step * step_hours:02d}:00" for day in days for step in range(per_day)]
    model = NetworkModel.model_validate(
        {
            "name": "two-day",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": timesteps,
            "components": [
                {"component_type": "Bus", "name": "bus"},
                {
                    "component_type": "Load",
                    "name": "load",
                    "bus": "bus",
                    "p_set": [100.0] * per_day + [50.0] * per_day if load is None else load,
                },
                {
                    "component_type": "Generator",
                    "name": "gas",
                    "bus": "bus",
                    "p_nom": 100.0,
                    "marginal_cost": 20.0,
                },
                {
                    "component_type": "Generator",
                    "name": "oil",
                    "bus": "bus",
                    "p_nom": 100.0,
                    "marginal_cost": 80.0,
                },
            ],
            "constraints": [
                {"name": name, "expression": expression} for name, expression in constraints
            ],
        }
    )
    weights = [float(step_hours)] * len(timesteps)
    model.set_snapshot_weightings({"objective": weights, "generators": weights, "stores": weights})
    return model


@requires_pypsa
@pytest.mark.parametrize("step_hours", [1, 3], ids=["hourly", "3-hourly with a weighting of 3"])
def test_a_limit_for_each_day_holds_the_gas_of_each_day_and_costs_120_000(step_hours: int) -> None:
    # Act
    written = _solve_keeping_run_values(_build_two_day_network(step_hours, _DAILY_GAS))

    # Assert
    per_day = 24 // step_hours
    gas = _series_of(written, "Generator", "p", "gas")
    assert _metadata(written)[OBJECTIVE] == pytest.approx(120_000.0, abs=1e-3)
    assert step_hours * sum(gas[:per_day]) == pytest.approx(1600.0, abs=1e-6)
    assert step_hours * sum(gas[per_day:]) == pytest.approx(1200.0, abs=1e-6)


@requires_pypsa
@pytest.mark.parametrize("step_hours", [1, 3], ids=["hourly", "3-hourly with a weighting of 3"])
def test_a_limit_for_each_day_reports_a_row_at_the_first_timestep_of_each_day(
    step_hours: int,
) -> None:
    # Arrange
    written = _solve_keeping_run_values(_build_two_day_network(step_hours, _DAILY_GAS))
    second_day = 24 // step_hours

    # Act
    duals = _constraint_rows(written, "dual", "daily_gas")
    values = _constraint_rows(written, "value", "daily_gas")
    slacks = _constraint_rows(written, "slack", "daily_gas")
    binding = _constraint_rows(written, "binding", "daily_gas")

    # Assert
    assert [held[2] for held in duals] == [None, 0, second_day]
    assert [held[3] for held in duals] == pytest.approx([-60.0, -60.0, 0.0], abs=1e-6)
    assert [held[2] for held in values + slacks] == [None, 0, second_day] * 2
    assert [held[3] for held in values] == pytest.approx([2800.0, 1600.0, 1200.0], abs=1e-6)
    assert [held[3] for held in slacks] == pytest.approx([400.0, 0.0, 400.0], abs=1e-6)
    assert [held[2:] for held in binding] == [(None, 1.0), (0, 1.0), (second_day, 0.0)]


@requires_pypsa
def test_a_limit_for_each_day_and_each_generator_reports_a_row_for_each() -> None:
    # Arrange
    each = ("daily_each", "sum(Generator.p, over=day) <= 16 * Generator.p_nom")

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(3, each))

    # Assert
    values = _constraint_rows(written, "value", "daily_each")
    assert _metadata(written)[OBJECTIVE] == pytest.approx(120_000.0, abs=1e-3)
    each_day = [held for held in values if held[1] is not None and held[2] is not None]
    assert [held[:3] for held in each_day] == [
        ("Generator", "gas", 0),
        ("Generator", "gas", 8),
        ("Generator", "oil", 0),
        ("Generator", "oil", 8),
    ]
    assert [held[3] for held in each_day] == pytest.approx([1600.0, 1200.0, 800.0, 0.0], abs=1e-6)


@requires_pypsa
def test_a_windowed_quantity_that_matches_nothing_counts_as_zero_for_each_day() -> None:
    # Arrange
    with_nothing = (
        "with_nothing",
        'sum(Generator["gas"].p, over=day)'
        ' + sum(sum(Generator[carrier="coal"].p, over=day), over=components) <= 1600',
    )

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(3, with_nothing))

    # Assert
    assert _metadata(written)[OBJECTIVE] == pytest.approx(120_000.0, abs=1e-3)


@requires_pypsa
def test_a_limit_for_each_month_has_one_row_for_a_month_the_timesteps_share() -> None:
    # Arrange
    monthly = ("monthly_gas", 'sum(Generator["gas"].p, over=month) <= 3000')

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(1, monthly))

    # Assert
    values = _constraint_rows(written, "value", "monthly_gas")
    assert [held[2] for held in values] == [None, 0]
    assert [held[3] for held in values] == pytest.approx([3000.0, 3000.0], abs=1e-6)


@requires_pypsa
def test_a_limit_for_each_month_holds_the_gas_of_each_month_apart() -> None:
    # Arrange
    monthly = ("monthly_gas", 'sum(Generator["gas"].p, over=month) <= 1600')
    model = _build_two_day_network(1, monthly, days=("2030-01-31", "2030-02-01"))

    # Act
    written = _solve_keeping_run_values(model)

    # Assert
    values = _constraint_rows(written, "value", "monthly_gas")
    assert [held[2] for held in values] == [None, 0, 24]
    assert [held[3] for held in values] == pytest.approx([2800.0, 1600.0, 1200.0], abs=1e-6)


@requires_pypsa
def test_each_side_of_a_daily_share_is_summed_for_its_own_day() -> None:
    """Gas would serve every hour, so a share of half the day's load binds on both days."""
    # Arrange
    share = (
        "daily_share",
        'sum(Generator["gas"].p, over=day) <= 0.5 * sum(Load["load"].p_set, over=day)',
    )

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(3, share))

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    assert 3 * sum(gas[:8]) == pytest.approx(1200.0, abs=1e-6)
    assert 3 * sum(gas[8:]) == pytest.approx(600.0, abs=1e-6)


@requires_pypsa
def test_a_mean_for_each_day_is_the_weighted_sum_over_the_hours_of_the_day() -> None:
    # Arrange
    mean = ("daily_mean", 'mean(Generator["gas"].p, over=day) <= 40')
    model = _build_two_day_network(3, mean)
    weights = [1.0, 5.0] * 8
    model.set_snapshot_weightings({"objective": weights, "generators": weights})

    # Act
    written = _solve_keeping_run_values(model)

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    weighted = [weight * power for weight, power in zip(weights, gas, strict=True)]
    assert sum(weighted[:8]) == pytest.approx(960.0, abs=1e-6)
    assert sum(weighted[8:]) == pytest.approx(960.0, abs=1e-6)


@requires_pypsa
@pytest.mark.parametrize(
    ("bound", "first_day", "second_day"),
    [
        ("0.1 * max(Load.p_set, over=day)", 240.0, 216.0),
        ("0.1 * min(Load.p_set, over=day)", 144.0, 216.0),
        ("0.5 * count(Load.p_set, over=day)", 288.0, 288.0),
    ],
    ids=["max", "min", "count"],
)
def test_an_input_reduced_for_each_day_bounds_the_gas_of_that_day(
    bound: str, first_day: float, second_day: float
) -> None:
    """The load varies within the first day, so its max and its min there differ."""
    # Arrange
    load = [100.0] * 4 + [60.0] * 4 + [90.0] * 8
    limit = ("limit", f'mean(Generator["gas"].p, over=day) <= sum({bound}, over=components)')

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(3, limit, load=load))

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    assert 3 * sum(gas[:8]) == pytest.approx(first_day, abs=1e-6)
    assert 3 * sum(gas[8:]) == pytest.approx(second_day, abs=1e-6)


@requires_pypsa
def test_a_lower_bound_on_the_mean_for_a_day_of_no_weight_fails_the_run_naming_the_day() -> None:
    """The mean of a day of no weight is zero, as the mean over all of time is."""
    # Arrange
    mean = ("daily_mean", 'mean(Generator["gas"].p, over=day) >= 10')
    model = _build_two_day_network(3, mean)
    weights = [3.0] * 8 + [0.0] * 8
    model.set_snapshot_weightings({"objective": [3.0] * 16, "generators": weights})

    # Act
    with pytest.raises(SolveError) as raised:
        _solve_keeping_run_values(model)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `daily_mean` cannot hold at `2030-01-02 00:00`: it holds no "
        "decision variable there, and its fixed values break it."
    )


@requires_pypsa
def test_an_upper_bound_on_the_mean_for_a_day_of_no_weight_leaves_the_other_day_bound() -> None:
    # Arrange
    mean = ("daily_mean", 'mean(Generator["gas"].p, over=day) <= 40')
    model = _build_two_day_network(3, mean)
    weights = [3.0] * 8 + [0.0] * 8
    model.set_snapshot_weightings({"objective": [3.0] * 16, "generators": weights})

    # Act
    written = _solve_keeping_run_values(model)

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    assert 3 * sum(gas[:8]) == pytest.approx(960.0, abs=1e-6)
    assert [held[2] for held in _constraint_rows(written, "value", "daily_mean")] == [None, 0]


@requires_pypsa
@pytest.mark.parametrize("step_hours", [1, 3], ids=["hourly", "3-hourly with a weighting of 3"])
def test_a_rolling_limit_holds_the_gas_of_a_day_of_timesteps_and_costs_120_000(
    step_hours: int,
) -> None:
    # Arrange
    per_day = 24 // step_hours
    rolling = ("rolling_gas", f'sum(Generator["gas"].p, over=rolling({per_day})) <= 1600')

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(step_hours, rolling))

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    assert _metadata(written)[OBJECTIVE] == pytest.approx(120_000.0, abs=1e-3)
    assert step_hours * sum(gas[:per_day]) == pytest.approx(1600.0, abs=1e-6)
    assert step_hours * sum(gas[per_day:]) == pytest.approx(1200.0, abs=1e-6)


@requires_pypsa
@pytest.mark.parametrize("step_hours", [1, 3], ids=["hourly", "3-hourly with a weighting of 3"])
def test_a_rolling_limit_reports_a_row_at_the_first_timestep_of_each_whole_window(
    step_hours: int,
) -> None:
    """The first window is the first day, where the limit binds at a dual of the 60 that oil
    costs more than gas."""
    # Arrange
    per_day = 24 // step_hours
    rolling = ("rolling_gas", f'sum(Generator["gas"].p, over=rolling({per_day})) <= 1600')
    written = _solve_keeping_run_values(_build_two_day_network(step_hours, rolling))
    gas = _series_of(written, "Generator", "p", "gas")

    # Act
    duals = _constraint_rows(written, "dual", "rolling_gas")
    values = _constraint_rows(written, "value", "rolling_gas")
    binding = _constraint_rows(written, "binding", "rolling_gas")

    # Assert
    firsts = list(range(per_day + 1))
    assert [held[2] for held in duals] == firsts
    assert [held[2] for held in values] == firsts
    assert [held[2] for held in binding] == firsts
    assert [held[3] for held in duals] == pytest.approx([-60.0] + [0.0] * per_day, abs=1e-6)
    assert [held[3] for held in values] == pytest.approx(
        [step_hours * sum(gas[first : first + per_day]) for first in firsts], abs=1e-6
    )
    assert binding[0][3] == 1.0


@requires_pypsa
def test_a_rolling_floor_solves_and_has_a_row_for_each_whole_window_alone() -> None:
    """A window cut short by the end of the timesteps could not reach the floor. The first and
    the last whole window share no timestep, so oil runs for 240 MWh in each."""
    # Arrange
    floor = ("rolling_oil", 'sum(Generator["oil"].p, over=rolling(24)) >= 240')

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(1, floor))

    # Assert
    rows = _constraint_rows(written, "value", "rolling_oil")
    assert _metadata(written)[OBJECTIVE] == pytest.approx(100_800.0, abs=1e-3)
    assert len(rows) == 48 - 23
    assert [held[2] for held in rows] == list(range(25))


@requires_pypsa
@pytest.mark.parametrize("kind", ["value", "slack", "dual", "binding"])
def test_a_rolling_constraint_stores_no_total_row(kind: str) -> None:
    # Arrange
    rolling = ("rolling_gas", 'sum(Generator["gas"].p, over=rolling(24)) <= 1600')

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(1, rolling))

    # Assert
    rows = _constraint_rows(written, kind, "rolling_gas")
    assert len(rows) == 25
    assert None not in [held[2] for held in rows]


@requires_pypsa
def test_a_rolling_mean_is_the_weighted_sum_over_the_hours_of_the_window() -> None:
    # Arrange
    mean = ("rolling_mean", 'mean(Generator["gas"].p, over=rolling(2)) <= 40')
    model = _build_two_day_network(3, mean)
    weights = [1.0, 5.0] * 8
    model.set_snapshot_weightings({"objective": weights, "generators": weights})

    # Act
    written = _solve_keeping_run_values(model)

    # Assert
    gas = _series_of(written, "Generator", "p", "gas")
    values = _constraint_rows(written, "value", "rolling_mean")
    assert [held[3] for held in values] == pytest.approx(
        [
            (weights[first] * gas[first] + weights[first + 1] * gas[first + 1]) / 6.0
            for first in range(15)
        ],
        abs=1e-6,
    )
    assert max(held[3] for held in values) == pytest.approx(40.0, abs=1e-6)


_VARYING_LOAD = [100.0] * 4 + [60.0] * 4 + [90.0] * 8


@requires_pypsa
@pytest.mark.parametrize(
    ("bound", "expected"),
    [
        ("max", [max(_VARYING_LOAD[first : first + 2]) for first in range(15)]),
        ("min", [min(_VARYING_LOAD[first : first + 2]) for first in range(15)]),
        ("count", [6.0] * 15),
        ("sum", [3 * sum(_VARYING_LOAD[first : first + 2]) for first in range(15)]),
        ("mean", [sum(_VARYING_LOAD[first : first + 2]) / 2 for first in range(15)]),
    ],
)
def test_an_input_reduced_over_a_rolling_window_bounds_the_gas_of_that_window(
    bound: str, expected: list[float]
) -> None:
    """A row's value and its slack add up to the bound it is held to."""
    # Arrange
    limit = (
        "limit",
        f'sum(Generator["gas"].p, over=rolling(2)) <= {bound}(Load["load"].p_set, over=rolling(2))',
    )

    # Act
    written = _solve_keeping_run_values(_build_two_day_network(3, limit, load=_VARYING_LOAD))

    # Assert
    values = _constraint_rows(written, "value", "limit")
    slacks = _constraint_rows(written, "slack", "limit")
    bounds = [value[3] + slack[3] for value, slack in zip(values, slacks, strict=True)]
    assert bounds == pytest.approx(expected, abs=1e-6)


@requires_pypsa
def test_a_rolling_window_of_more_timesteps_than_the_network_has_fails_the_run_as_invalid() -> None:
    # Arrange
    rolling = ("rolling_gas", 'sum(Generator["gas"].p, over=rolling(17)) <= 1600')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(_build_two_day_network(3, rolling))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "rolling_gas" in (raised.value.detail or "")
    assert "needs 17 timesteps (51 hours), and the network has 16 (48 hours)" in (
        raised.value.detail or ""
    )
