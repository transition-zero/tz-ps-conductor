"""Real HiGHS solves of Calliope's operate mode on a one-node network whose capacities are
fixed."""

from __future__ import annotations

import json
from typing import Any

import pandas as pd
import pytest
from tz_ps_calliope.methods import FIXED_CAPACITIES
from tz_ps_models import CustomConstraint, FailureReason, NetworkModel
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, SolveError, SolverDependencies
from tz_ps_solver_calliope import CalliopeSolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor.network import Network

_TIMESTEPS = [str(timestep) for timestep in pd.date_range("2005-01-01", periods=48, freq="h")]

_ROLLING = {"window": "12h", "horizon": "24h"}

OPERATE = "operate"


def _bounded(family: str, value: float) -> dict[str, float]:
    return {f"{family}_min": value, f"{family}_max": value}


def _build_network(
    *,
    demand: list[float] | None = None,
    capacity: dict[str, float] | None = None,
    constraints: tuple[CustomConstraint, ...] = (),
) -> NetworkModel:
    network = Network("one-node", "calliope")
    network.set_timesteps(_TIMESTEPS)
    network.add_component("Global", "global", objective="min_cost_optimisation")
    network.add_component("Node", "region1")
    network.add_component(
        "Tech",
        "ccgt",
        base_tech="supply",
        **{"carrier_out[carriers=power]": True, "cost_flow_out[costs=monetary]": 0.02},
    )
    network.add_component(
        "TechNode",
        "ccgt@region1",
        tech="ccgt",
        node="region1",
        **(capacity or {**_bounded("flow_cap", 2000.0), **_bounded("source_cap", 1e5)}),
    )
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{"carrier_in[carriers=power]": True}
    )
    network.add_component(
        "TechNode",
        "demand_power@region1",
        tech="demand_power",
        node="region1",
        sink_use_equals=demand or [1000.0] * len(_TIMESTEPS),
        **_bounded("flow_cap", 3000.0),
    )
    network.constraints = list(constraints)
    network.validate()
    return network.model


def _solve(request: Any) -> NetworkHandover:
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))
    return solver.solve(request)


def _refuse(request: Any) -> SolveError:
    with pytest.raises(SolveError) as raised:
        _solve(request)
    return raised.value


def _assert_nothing_written(handover: NetworkHandover) -> None:
    with pytest.raises(ObjectNotFoundError):
        handover.open_topology_for_read()


def _list_written_attributes(handover: NetworkHandover) -> set[str]:
    with handover.open_topology_for_read() as stream:
        document: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    with open_connection(handover, None) as connection:
        rows = connection.execute(
            "SELECT DISTINCT attribute FROM read_parquet('handover://series')"
        ).fetchall()
    return {
        *(str(parameter["attribute"]) for parameter in document["parameters"]),
        *document["metadata"],
        *(str(row[0]) for row in rows),
    }


def test_operate_writes_each_windows_dispatch_and_no_value_of_one_window_alone(
    build_solve_request: Any,
) -> None:
    # Act
    written = _solve(build_solve_request(_build_network(), _ROLLING, OPERATE))

    # Assert
    attributes = _list_written_attributes(written)
    assert "flow_out[carriers=power]" in attributes
    one_window_alone = {"cost[costs=monetary]", "systemwide_capacity_factor[carriers=power]"}
    assert one_window_alone.isdisjoint(attributes)


def test_one_operate_window_that_is_not_optimal_fails_the_run_naming_that_window(
    build_solve_request: Any,
) -> None:
    # Arrange
    demand = [1000.0] * len(_TIMESTEPS)
    demand[30] = 2500.0
    request = build_solve_request(_build_network(demand=demand), _ROLLING, OPERATE)

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.INFEASIBLE
    assert "2005-01-01 12:00" in str(refused)
    _assert_nothing_written(request.output_handover)


def test_a_window_calliope_cannot_read_fails_the_run_naming_it(build_solve_request: Any) -> None:
    # Arrange
    params = {"window": "fortnightly", "horizon": "24h"}
    request = build_solve_request(_build_network(), params, OPERATE)

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.SOLVER_ERROR
    assert "fortnightly" in str(refused)


def test_a_horizon_shorter_than_its_window_fails_the_run(build_solve_request: Any) -> None:
    # Arrange
    params = {"window": "12h", "horizon": "6h"}
    request = build_solve_request(_build_network(), params, OPERATE)

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.SOLVER_ERROR
    assert "'6h'" in str(refused)
    _assert_nothing_written(request.output_handover)


def test_operate_checks_its_preconditions_again_before_calliope_reads_the_model(
    monkeypatch: pytest.MonkeyPatch, build_solve_request: Any
) -> None:
    # Arrange
    import calliope.model

    def _never(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("calliope.read_dict was called")

    monkeypatch.setattr(calliope.model, "read_dict", _never)
    free = _build_network(capacity={"flow_cap_max": 2000.0, **_bounded("source_cap", 1e5)})
    request = build_solve_request(free, _ROLLING, OPERATE)

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.INVALID
    assert FIXED_CAPACITIES.unmet_detail in str(refused)
    _assert_nothing_written(request.output_handover)


def test_operate_refuses_a_network_holding_custom_constraints(build_solve_request: Any) -> None:
    # Arrange
    constrained = _build_network(
        constraints=(
            CustomConstraint(name="cap", expression='sum(TechNode[techs="ccgt"].flow_out) <= 1e9'),
        )
    )
    request = build_solve_request(constrained, _ROLLING, OPERATE)

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.INVALID
    assert "custom constraint" in str(refused)


def test_a_parameter_only_operate_declares_fails_a_plan_run_naming_it(
    build_solve_request: Any,
) -> None:
    # Arrange
    request = build_solve_request(_build_network(), {"window": "12h"}, "plan")

    # Act
    refused = _refuse(request)

    # Assert
    assert refused.reason is FailureReason.SOLVER_ERROR
    assert "'window'" in str(refused)
