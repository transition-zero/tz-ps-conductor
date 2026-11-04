from __future__ import annotations

import importlib.util
import json
import math
from dataclasses import replace
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    NetworkModel,
    ObjectKey,
    build_constraint_binding_key,
    build_constraint_dual_key,
)
from tz_ps_ports import NetworkHandover, SolveError, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa._custom_constraints import add_compiled_constraints, compile_constraints
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_pypsa.statics import build_pypsa_network
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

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


def _three_node_components() -> list[dict[str, Any]]:
    """VIC and SA joined by an extendable link, and a battery at VIC charged and discharged
    through two links. Wind costs more to build than solar and gas, so a solve with no
    constraint builds little of it, and the discharger is cheaper than the charger."""
    return [
        {"component_type": "Bus", "name": "VIC"},
        {"component_type": "Bus", "name": "VIC battery"},
        {"component_type": "Bus", "name": "SA"},
        {"component_type": "Load", "name": "vic_load", "bus": "VIC", "p_set": list(_VIC_LOAD)},
        {"component_type": "Load", "name": "sa_load", "bus": "SA", "p_set": list(_SA_LOAD)},
        {
            "component_type": "Generator",
            "name": "vic_gas",
            "bus": "VIC",
            "carrier": "gas",
            "p_nom_extendable": True,
            "capital_cost": 5.0,
            "marginal_cost": 60.0,
        },
        {
            "component_type": "Generator",
            "name": "vic_wind",
            "bus": "VIC",
            "carrier": "wind",
            "p_nom_extendable": True,
            "capital_cost": 100.0,
            "p_max_pu": [0.9, 0.1, 0.5],
        },
        {
            "component_type": "Generator",
            "name": "sa_solar",
            "bus": "SA",
            "carrier": "solar",
            "p_nom_extendable": True,
            "capital_cost": 30.0,
            "p_max_pu": [0.0, 0.8, 0.6],
        },
        {
            "component_type": "Generator",
            "name": "sa_gas",
            "bus": "SA",
            "carrier": "gas",
            "p_nom": 200.0,
            "marginal_cost": 70.0,
        },
        {
            "component_type": "Link",
            "name": "vic_sa",
            "bus0": "VIC",
            "bus1": "SA",
            "p_nom_extendable": True,
            "p_min_pu": -1.0,
            "capital_cost": 2.0,
        },
        {
            "component_type": "Store",
            "name": "vic_battery",
            "bus": "VIC battery",
            "e_nom_extendable": True,
            "e_cyclic": True,
            "capital_cost": 1.0,
        },
        {
            "component_type": "Link",
            "name": "vic_charger",
            "bus0": "VIC",
            "bus1": "VIC battery",
            "carrier": "battery charger",
            "efficiency": 0.9,
            "p_nom_extendable": True,
            "capital_cost": 3.0,
        },
        {
            "component_type": "Link",
            "name": "vic_discharger",
            "bus0": "VIC battery",
            "bus1": "VIC",
            "carrier": "battery discharger",
            "efficiency": 0.9,
            "p_nom_extendable": True,
            "capital_cost": 1.0,
        },
    ]


def _three_node_network(
    *constraints: tuple[str, str], extra: tuple[dict[str, Any], ...] = ()
) -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "three-node",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": list(_TIMESTEPS),
            "components": [*_three_node_components(), *extra],
            "constraints": [
                {"name": name, "expression": expression} for name, expression in constraints
            ],
        }
    )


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
def test_without_the_constraints_the_network_breaks_both() -> None:
    # Act
    written = _solve(_three_node_network())

    # Assert
    assert _battery_ratio(written) != pytest.approx(0.95, abs=1e-3)
    assert _wind_share(written) < 0.29


@requires_pypsa
def test_the_battery_ratio_holds_in_the_capacities_chosen() -> None:
    # Act
    written = _solve(_three_node_network(("battery_ratio", _BATTERY_RATIO)))

    # Assert
    assert _battery_ratio(written) == pytest.approx(0.95, abs=1e-6)


@requires_pypsa
def test_the_wind_share_holds_in_the_energy_dispatched() -> None:
    # Act
    written = _solve(_three_node_network(("wind_share", _WIND_SHARE)))

    # Assert
    assert _wind_share(written) == pytest.approx(0.3, abs=1e-6)


@requires_pypsa
def test_a_binding_constraint_reports_its_dual_and_that_it_binds() -> None:
    # Act
    metadata = _metadata(_solve(_three_node_network(("wind_share", _WIND_SHARE))))

    # Assert
    assert metadata[build_constraint_binding_key("wind_share")] is True
    assert metadata[build_constraint_dual_key("wind_share")] > 1.0


@requires_pypsa
def test_the_objective_and_duals_are_those_an_lp_file_solve_gives() -> None:
    # Arrange
    model = _three_node_network(("battery_ratio", _BATTERY_RATIO), ("wind_share", _WIND_SHARE))
    network = build_pypsa_network(model)
    compiled = compile_constraints(network, model.constraints)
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
        for constraint in compiled
    } | {OBJECTIVE: network.objective}

    # Act
    metadata = _metadata(_solve(model))

    # Assert
    assert {key: metadata[key] for key in expected} == pytest.approx(expected, rel=1e-9)


@requires_pypsa
def test_a_slack_constraint_reports_a_zero_dual_and_that_it_does_not_bind() -> None:
    # Arrange
    loose = ("loose", "sum(Generator.p_nom) <= 100000")

    # Act
    metadata = _metadata(_solve(_three_node_network(loose)))

    # Assert
    assert metadata[build_constraint_binding_key("loose")] is False
    assert metadata[build_constraint_dual_key("loose")] == pytest.approx(0.0, abs=1e-9)


@requires_pypsa
def test_every_constraint_is_reported_by_its_own_name() -> None:
    # Act
    metadata = _metadata(
        _solve(_three_node_network(("battery_ratio", _BATTERY_RATIO), ("wind_share", _WIND_SHARE)))
    )

    # Assert
    assert {
        name
        for name in ("battery_ratio", "wind_share")
        if build_constraint_binding_key(name) in metadata
        and build_constraint_dual_key(name) in metadata
    } == {"battery_ratio", "wind_share"}


@requires_pypsa
def test_a_fixed_capacity_counts_as_a_constant() -> None:
    """sa_gas is fixed at 200, so the gas capacity built at VIC is pushed to 50."""
    # Arrange
    gas = ("gas", 'sum(Generator[carrier="gas"].p_nom) >= 250')

    # Act
    written = _solve(_three_node_network(gas))

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_gas", "p_nom_opt") == pytest.approx(
        50.0, abs=1e-6
    )


@requires_pypsa
def test_a_links_far_end_counts_its_flow_after_the_efficiency() -> None:
    """The discharger delivers 0.9 of what it draws, so delivering at most 18 draws at most
    20, which the cheap wind at t0 makes it draw."""
    # Arrange
    delivered = ("delivered", 'sum(Link[name="vic_discharger"].p1) >= -18')

    # Act
    written = _solve(_three_node_network(delivered))

    # Assert
    assert sum(_series_of(written, "Link", "p0", "vic_discharger")) == pytest.approx(20.0, abs=1e-6)


@requires_pypsa
def test_an_inactive_component_is_left_out() -> None:
    # Arrange
    idle_wind = {
        "component_type": "Generator",
        "name": "idle_wind",
        "bus": "VIC",
        "carrier": "wind",
        "p_nom_extendable": True,
        "active": False,
    }
    model = _three_node_network(
        ("wind_floor", 'sum(Generator[carrier="wind"].p_nom) >= 10'), extra=(idle_wind,)
    )

    # Act
    written = _solve(model)

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_wind", "p_nom_opt") == pytest.approx(
        10.0, abs=1e-6
    )


@requires_pypsa
def test_a_constraint_of_constants_alone_fails_the_run_as_invalid_naming_it() -> None:
    # Arrange
    fixed = ("fixed_only", 'sum(Load.p_set) + sum(Generator[name="sa_gas"].p_nom) >= 10')

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(_three_node_network(fixed))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "fixed_only" in (raised.value.detail or "")


@requires_pypsa
def test_an_input_with_no_value_at_a_timestep_fails_the_run_as_invalid_naming_it() -> None:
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
        _solve(_three_node_network(gap, extra=(peaker,)))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert raised.value.detail == (
        "Custom constraint `gap` cannot be held: Generator `vic_peaker` has no p_set at "
        "timestep `t1`."
    )


@requires_pypsa
def test_a_quantity_that_matches_nothing_counts_as_zero() -> None:
    # Arrange
    with_nothing = (
        "with_nothing",
        'sum(Generator[carrier="wind"].p_nom) + sum(Generator[carrier="nuclear"].p_nom) >= 10',
    )

    # Act
    written = _solve(_three_node_network(with_nothing))

    # Assert
    assert _whole_horizon_output(written, "Generator", "vic_wind", "p_nom_opt") == pytest.approx(
        10.0, abs=1e-6
    )


@requires_pypsa
def test_dispatch_and_input_sums_are_weighted_by_the_snapshot_weightings() -> None:
    """A network holds no weightings yet, so this sets them on the PyPSA network itself."""
    # Arrange
    model = _three_node_network(("wind_share", _WIND_SHARE))
    network = build_pypsa_network(model)
    weights = [1.0, 3.0, 1.0]
    network.snapshot_weightings["generators"] = weights
    compiled = compile_constraints(network, model.constraints)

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
def test_a_milp_reports_whether_a_constraint_binds_and_no_dual() -> None:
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
    model = _three_node_network(("wind_share", _WIND_SHARE), extra=(committable,))

    # Act
    metadata = _metadata(_solve(model))

    # Assert
    assert metadata[build_constraint_binding_key("wind_share")] is True
    assert build_constraint_dual_key("wind_share") not in metadata


@requires_pypsa
def test_terms_that_cancel_fail_the_run_as_invalid_naming_it() -> None:
    # Arrange
    cancelling = ("cancelling", "sum(Generator.p_nom) - sum(Generator.p_nom) <= 5")

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(_three_node_network(cancelling))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "cancelling" in (raised.value.detail or "")


@requires_pypsa
def test_terms_that_cancel_up_to_rounding_fail_the_run_as_invalid_naming_it() -> None:
    # Arrange
    cancelling = (
        "rounding",
        "0.1 * sum(Generator.p_nom) + 0.2 * sum(Generator.p_nom) - 0.3 * sum(Generator.p_nom) >= 5",
    )

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(_three_node_network(cancelling))

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "rounding" in (raised.value.detail or "")


@requires_pypsa
def test_terms_on_the_same_variables_combine() -> None:
    # Arrange
    doubled_less_one = (
        "solar_cap",
        '2 * sum(Generator[name="sa_solar"].p_nom) - sum(Generator[name="sa_solar"].p_nom) <= 5',
    )

    # Act
    written = _solve(_three_node_network(doubled_less_one))

    # Assert
    assert _whole_horizon_output(written, "Generator", "sa_solar", "p_nom_opt") == pytest.approx(
        5.0, abs=1e-6
    )


@requires_pypsa
def test_a_binding_upper_cap_reports_a_negative_dual() -> None:
    # Arrange
    cap = ("solar_cap", 'sum(Generator[name="sa_solar"].p_nom) <= 5')

    # Act
    metadata = _metadata(_solve(_three_node_network(cap)))

    # Assert
    assert metadata[build_constraint_binding_key("solar_cap")] is True
    assert metadata[build_constraint_dual_key("solar_cap")] < 0.0


@requires_pypsa
def test_a_custom_constraint_is_still_held_and_reported_with_limits_as_bounds() -> None:
    # Arrange
    model = _three_node_network(("wind_share", _WIND_SHARE))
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
