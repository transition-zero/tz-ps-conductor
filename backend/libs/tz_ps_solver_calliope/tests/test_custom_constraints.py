"""Real HiGHS solves of a one-node Calliope network holding custom constraints."""

from __future__ import annotations

import importlib.util
import json
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import (
    CustomConstraint,
    FailureReason,
    NetworkModel,
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
)
from tz_ps_ports import NetworkHandover, SolveError, SolverDependencies
from tz_ps_solver_calliope import CalliopeSolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_composer.network import Network

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

_TIMESTEPS = [str(timestep) for timestep in pd.date_range("2005-01-01", periods=4, freq="h")]
_DEMAND = [100.0, 80.0, 60.0, 100.0]


def _build_network(
    *constraints: tuple[str, str],
    milp: bool = False,
    techs: tuple[str, str] = ("ccgt", "peaker"),
    carrier: str = "power",
    node: str = "region1",
) -> NetworkModel:
    """The first tech's capacity is cheaper than the second's, so without a constraint the
    first alone meets the peak demand of 100."""
    cheap, dear = techs
    network = Network("one-node", "calliope")
    network.set_timesteps(_TIMESTEPS)
    settings: dict[str, Any] = {"objective": "min_cost_optimisation"}
    if milp:
        settings["math"] = "milp: null\n"
    network.add_component("Global", "global", **settings)
    network.add_component("Node", node)
    for name, capacity_cost in ((cheap, 10.0), (dear, 30.0)):
        sizing = (
            {"cap_method": "integer", "flow_cap_per_unit": 10.0}
            if milp and name == dear
            else {"flow_cap_max": 1000.0}
        )
        network.add_component(
            "Tech",
            name,
            base_tech="supply",
            lifetime=25.0,
            **sizing,
            **{
                f"carrier_out[carriers={carrier}]": True,
                "cost_flow_cap[costs=monetary]": capacity_cost,
                "cost_flow_out[costs=monetary]": 0.01,
                "cost_interest_rate[costs=monetary]": 0.1,
            },
        )
        network.add_component("TechNode", f"{name}@{node}", tech=name, node=node)
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{f"carrier_in[carriers={carrier}]": True}
    )
    network.add_component(
        "TechNode",
        f"demand_power@{node}",
        tech="demand_power",
        node=node,
        sink_use_equals=_DEMAND,
    )
    network.constraints = [
        CustomConstraint(name=name, expression=expression) for name, expression in constraints
    ]
    network.validate()
    return network.model


def _solve(model: NetworkModel, build_solve_request: Any) -> NetworkHandover:
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))
    return solver.solve(build_solve_request(model))


def _metadata(written: NetworkHandover) -> dict[str, Any]:
    with written.open_topology_for_read() as stream:
        metadata: dict[str, Any] = json.loads(stream.read().decode("utf-8"))["metadata"]
    return metadata


def _flow_cap(
    written: NetworkHandover, tech: str, carrier: str = "power", node: str = "region1"
) -> float:
    with written.open_topology_for_read() as stream:
        parameters = json.loads(stream.read().decode("utf-8"))["parameters"]
    (values,) = [
        parameter["values"]
        for parameter in parameters
        if parameter["component_name"] == f"{tech}@{node}"
        and parameter["attribute"] == f"flow_cap[carriers={carrier}]"
    ]
    return float(values[0])


def _energy(written: NetworkHandover, tech: str) -> list[float]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT value FROM read_parquet('handover://series') "
            "WHERE component_name = ? AND attribute = 'flow_out[carriers=power]' "
            "ORDER BY timestep_index",
            [f"{tech}@region1"],
        ).fetchall()
    return [float(value) for (value,) in rows]


def test_without_a_constraint_ccgt_alone_meets_the_peak(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network()

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "ccgt") == pytest.approx(100.0, abs=1e-6)
    assert _flow_cap(written, "peaker") == pytest.approx(0.0, abs=1e-6)


def test_a_capacity_cap_holds_binds_and_reports_its_dual(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(("ccgt_cap", 'sum(TechNode[techs="ccgt"].flow_cap) <= 50'))

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "ccgt") == pytest.approx(50.0, abs=1e-6)
    assert _flow_cap(written, "peaker") == pytest.approx(50.0, abs=1e-6)
    metadata = _metadata(written)
    assert metadata[build_constraint_binding_key("ccgt_cap")] is True
    assert metadata[build_constraint_dual_key("ccgt_cap")] < 0.0


def test_a_ratio_between_two_techs_holds(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(
        (
            "ratio",
            'sum(TechNode[techs="peaker"].flow_cap) >= 0.25 * sum(TechNode[techs="ccgt"].flow_cap)',
        )
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    ccgt, peaker = _flow_cap(written, "ccgt"), _flow_cap(written, "peaker")
    assert peaker == pytest.approx(0.25 * ccgt, abs=1e-6)
    assert ccgt + peaker == pytest.approx(100.0, abs=1e-6)
    metadata = _metadata(written)
    assert metadata[build_constraint_binding_key("ratio")] is True
    assert metadata[build_constraint_dual_key("ratio")] > 0.0


def test_a_slack_constraint_is_not_binding_and_has_a_dual_of_zero(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(
        ("loose", 'sum(TechNode[techs="ccgt"].flow_cap) <= 500'),
        ("tight", 'sum(TechNode[techs="ccgt", nodes="region1", carriers="power"].flow_cap) <= 50'),
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    metadata = _metadata(written)
    assert metadata[build_constraint_binding_key("loose")] is False
    assert metadata[build_constraint_dual_key("loose")] == pytest.approx(0.0, abs=1e-9)
    assert metadata[build_constraint_binding_key("tight")] is True


def test_a_single_row_constraint_reports_its_value_and_its_slack_below_a_cap(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("loose", 'sum(TechNode[techs="ccgt"].flow_cap) <= 500'))

    # Act
    metadata = _metadata(_solve(model, build_solve_request))

    # Assert
    assert metadata[build_constraint_value_key("loose")] == pytest.approx(100.0, abs=1e-6)
    assert metadata[build_constraint_slack_key("loose")] == pytest.approx(400.0, abs=1e-6)


def test_a_single_row_constraint_reports_its_slack_above_a_floor(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("floor", 'sum(TechNode[techs="ccgt"].flow_cap) >= 10'))

    # Act
    metadata = _metadata(_solve(model, build_solve_request))

    # Assert
    assert metadata[build_constraint_value_key("floor")] == pytest.approx(100.0, abs=1e-6)
    assert metadata[build_constraint_slack_key("floor")] == pytest.approx(90.0, abs=1e-6)


def test_a_flow_sum_adds_every_timestep(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(("peaker_energy", 'sum(TechNode[techs="peaker"].flow_out) >= 120'))

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert sum(_energy(written, "peaker")) == pytest.approx(120.0, abs=1e-6)
    assert _metadata(written)[build_constraint_binding_key("peaker_energy")] is True


def test_a_quantity_that_matches_nothing_counts_as_zero(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(
        (
            "cap",
            'sum(TechNode[techs="ccgt"].flow_cap) + sum(TechNode[techs="ghost"].flow_cap) <= 50',
        )
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "ccgt") == pytest.approx(50.0, abs=1e-6)


def test_a_constraint_with_no_variable_fails_the_run_as_invalid_naming_it(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("nothing", 'sum(TechNode[techs="ghost"].flow_cap) <= 5'))

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(model, build_solve_request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "`nothing`" in str(raised.value)


def test_a_milp_reports_binding_and_no_dual(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(("ccgt_cap", 'sum(TechNode[techs="ccgt"].flow_cap) <= 50'), milp=True)

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    metadata = _metadata(written)
    assert metadata[build_constraint_binding_key("ccgt_cap")] is True
    assert build_constraint_dual_key("ccgt_cap") not in metadata


def test_a_constraint_written_with_its_quantity_on_the_right_holds(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("ccgt_cap", '50 >= sum(TechNode[techs="ccgt"].flow_cap)'))

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "ccgt") == pytest.approx(50.0, abs=1e-6)
    assert _metadata(written)[build_constraint_binding_key("ccgt_cap")] is True


def test_a_filter_holds_labels_calliope_could_not_parse_in_its_maths(
    build_solve_request: Any,
) -> None:
    # Arrange
    carrier, node = "power-ac", "café"
    model = _build_network(
        (
            "storage_cap",
            'sum(TechNode[techs="storage", carriers="power-ac", nodes="café"].flow_cap) <= 50',
        ),
        ("storage_energy", 'sum(TechNode[techs="storage"].flow_out) >= 0'),
        techs=("storage", "peaker"),
        carrier=carrier,
        node=node,
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "storage", carrier, node) == pytest.approx(50.0, abs=1e-6)
    assert _flow_cap(written, "peaker", carrier, node) == pytest.approx(50.0, abs=1e-6)
    metadata = _metadata(written)
    assert metadata[build_constraint_binding_key("storage_cap")] is True
    assert metadata[build_constraint_dual_key("storage_cap")] < 0.0
    assert metadata[build_constraint_binding_key("storage_energy")] is False


def _energy_of(written: NetworkHandover, component: str, carrier: str) -> list[float]:
    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT value FROM read_parquet('handover://series') "
            "WHERE component_name = ? AND attribute = ? ORDER BY timestep_index",
            [component, f"flow_out[carriers={carrier}]"],
        ).fetchall()
    return [float(value) for (value,) in rows]


def _run_values(written: NetworkHandover, kind: str, name: str) -> list[tuple[Any, ...]]:
    with open_connection(written, None) as connection:
        return connection.execute(
            "SELECT component_type, component_name, timestep_index, value "
            "FROM read_parquet('handover://run_values') WHERE kind = ? AND name = ? "
            "ORDER BY component_name NULLS FIRST, timestep_index NULLS FIRST",
            [kind, name],
        ).fetchall()


def test_a_per_timestep_constraint_holds_at_every_timestep(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(
        ("ccgt_hourly", 'sum(TechNode[techs="ccgt"].flow_out, over=components) <= 70')
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _energy(written, "ccgt") == pytest.approx([70.0, 70.0, 60.0, 70.0], abs=1e-6)
    assert _energy(written, "peaker") == pytest.approx([30.0, 10.0, 0.0, 30.0], abs=1e-6)


def test_a_per_timestep_constraint_reports_where_each_timestep_binds_with_its_dual(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(
        ("ccgt_hourly", 'sum(TechNode[techs="ccgt"].flow_out, over=components) <= 70')
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    binding = _run_values(written, "binding", "ccgt_hourly")
    assert binding == [
        (None, None, None, 3.0),
        (None, None, 0, 1.0),
        (None, None, 1, 1.0),
        (None, None, 2, 0.0),
        (None, None, 3, 1.0),
    ]
    duals = {index: value for _, _, index, value in _run_values(written, "dual", "ccgt_hourly")}
    assert set(duals) == {None, 0, 1, 2, 3}
    assert duals[2] == pytest.approx(0.0, abs=1e-9)
    assert duals[None] == pytest.approx(sum(duals[index] for index in range(4)))
    assert duals[None] < 0.0
    assert build_constraint_binding_key("ccgt_hourly") not in _metadata(written)


def test_a_per_timestep_constraint_reports_each_timestep_s_value_and_slack(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(
        ("ccgt_hourly", 'sum(TechNode[techs="ccgt"].flow_out, over=components) <= 70')
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    values = [held[3] for held in _run_values(written, "value", "ccgt_hourly")]
    slacks = [held[3] for held in _run_values(written, "slack", "ccgt_hourly")]
    assert values == pytest.approx([270.0, 70.0, 70.0, 60.0, 70.0], abs=1e-6)
    assert slacks == pytest.approx([10.0, 0.0, 0.0, 10.0, 0.0], abs=1e-6)
    assert build_constraint_value_key("ccgt_hourly") not in _metadata(written)


def test_a_per_cell_constraint_over_carriers_holds_and_writes_no_run_values(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("caps", 'TechNode[techs in ("ccgt", "peaker")].flow_cap <= 60'))

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "ccgt") == pytest.approx(60.0, abs=1e-6)
    assert _flow_cap(written, "peaker") == pytest.approx(40.0, abs=1e-6)
    assert _run_values(written, "binding", "caps") == []
    assert build_constraint_binding_key("caps") not in _metadata(written)


def test_total_timestep_weight_and_a_mean_over_time_compile(build_solve_request: Any) -> None:
    # Arrange
    model = _build_network(
        (
            "peaker_mean",
            'mean(TechNode["peaker@region1"].flow_out, over=time) >= 40 / total_timestep_weight()',
        )
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert sum(_energy(written, "peaker")) == pytest.approx(40.0, abs=1e-6)
    assert _metadata(written)[build_constraint_binding_key("peaker_mean")] is True


@pytest.mark.parametrize("function", ["sum", "mean"])
def test_a_collapse_over_sides_holding_different_cells_adds_only_the_shared_cells(
    build_solve_request: Any, function: str
) -> None:
    # Arrange
    model = _build_network(
        (
            "shared",
            f'{function}(TechNode[techs in ("ccgt", "peaker")].flow_cap'
            ' + TechNode[techs="peaker"].flow_cap) >= 80',
        )
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _flow_cap(written, "peaker") == pytest.approx(40.0, abs=1e-6)
    assert _flow_cap(written, "ccgt") == pytest.approx(60.0, abs=1e-6)


def test_a_sum_of_total_timestep_weight_alone_fails_the_run_as_invalid(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_network(("weight_only", "sum(total_timestep_weight()) <= 1"))

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(model, build_solve_request)

    # Assert
    assert raised.value.reason is FailureReason.INVALID
    assert "`weight_only`" in str(raised.value)


def _build_heat_and_power_network(*constraints: tuple[str, str]) -> NetworkModel:
    """A CHP turns gas into electricity and heat; a grid and a boiler back each up at a
    higher cost. Each demand is 25 in every timestep."""
    network = Network("chp", "calliope")
    network.set_timesteps(_TIMESTEPS)
    network.add_component("Global", "global", objective="min_cost_optimisation")
    network.add_component("Node", "town")
    costs = {"cost_interest_rate[costs=monetary]": 0.1}
    techs: list[tuple[str, dict[str, Any]]] = [
        (
            "gas_supply",
            {
                "base_tech": "supply",
                "carrier_out[carriers=gas]": True,
                "cost_flow_out[costs=monetary]": 0.01,
            },
        ),
        (
            "chp",
            {
                "base_tech": "conversion",
                "carrier_in[carriers=gas]": True,
                "carrier_out[carriers=electricity]": True,
                "carrier_out[carriers=heat]": True,
                "cost_flow_cap[costs=monetary]": 1.0,
            },
        ),
        (
            "grid",
            {
                "base_tech": "supply",
                "carrier_out[carriers=electricity]": True,
                "cost_flow_out[costs=monetary]": 1.0,
            },
        ),
        (
            "boiler",
            {
                "base_tech": "supply",
                "carrier_out[carriers=heat]": True,
                "cost_flow_out[costs=monetary]": 1.0,
            },
        ),
    ]
    for name, values in techs:
        network.add_component("Tech", name, lifetime=25.0, flow_cap_max=1000.0, **values, **costs)
        network.add_component("TechNode", f"{name}@town", tech=name, node="town")
    for carrier in ("electricity", "heat"):
        network.add_component(
            "Tech",
            f"demand_{carrier}",
            base_tech="demand",
            **{f"carrier_in[carriers={carrier}]": True},
        )
        network.add_component(
            "TechNode",
            f"demand_{carrier}@town",
            tech=f"demand_{carrier}",
            node="town",
            sink_use_equals=[25.0] * len(_TIMESTEPS),
        )
    network.constraints = [
        CustomConstraint(name=name, expression=expression) for name, expression in constraints
    ]
    network.validate()
    return network.model


def test_a_bare_flow_with_two_carriers_keeps_a_carrier_per_cell(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_heat_and_power_network(("chp_each", 'TechNode[techs="chp"].flow_out <= 30'))

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    assert _energy_of(written, "chp@town", "electricity") == pytest.approx([25.0] * 4, abs=1e-6)
    assert _energy_of(written, "chp@town", "heat") == pytest.approx([25.0] * 4, abs=1e-6)
    assert sum(_energy_of(written, "grid@town", "electricity")) == pytest.approx(0.0, abs=1e-6)


def test_a_sum_over_components_adds_the_carriers_of_each_timestep(
    build_solve_request: Any,
) -> None:
    # Arrange
    model = _build_heat_and_power_network(
        ("chp_total", 'sum(TechNode[techs="chp"].flow_out, over=components) <= 30')
    )

    # Act
    written = _solve(model, build_solve_request)

    # Assert
    electricity = _energy_of(written, "chp@town", "electricity")
    heat = _energy_of(written, "chp@town", "heat")
    totals = [first + second for first, second in zip(electricity, heat, strict=True)]
    assert totals == pytest.approx([30.0] * 4, abs=1e-6)
