from __future__ import annotations

import importlib.util
import json
from collections.abc import Mapping
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    DimensionLabel,
    FailureReason,
    NetworkDimension,
    NetworkModel,
    ObjectKey,
    Parameter,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import (
    MeasuresRequest,
    NetworkHandover,
    SolveError,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.run_warnings import STOCHASTIC_SHADOW_PRICES_NOT_REPORTED
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

_GAS_LIMIT: tuple[dict[str, Any], ...] = (
    {"component_type": "Carrier", "name": "gas", "co2_emissions": 1.0},
    {
        "component_type": "GlobalConstraint",
        "name": "gas_limit",
        "type": "primary_energy",
        "carrier_attribute": "co2_emissions",
        "sense": "<=",
        "constant": 3.0,
    },
)


_LABELS = {"low": ("Low gas price", 0.4), "high": ("High gas price", 0.6)}


def _gas_price_network(
    *extra: dict[str, Any],
    gas_carrier: str = "",
    labels: Mapping[str, tuple[str, float]] = _LABELS,
    gas_cost: float = 60.0,
) -> NetworkModel:
    """One bus with a load of 1 MW over four timesteps, a solar and a gas generator that the
    solve sizes, and gas at 60 in ``low`` (0.4) and 100 in ``high`` (0.6). PyPSA solves it
    to 139.03 with 5 MW of solar and 1 MW of gas. ``labels`` gives each stochastic
    scenario's display name and weight by its key, and none for a network with no
    scenario."""
    model = NetworkModel.model_validate(
        {
            "name": "gas-price",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("t0", "t1", "t2", "t3"),
            "components": [
                {"component_type": "Bus", "name": "DE"},
                {"component_type": "Load", "name": "demand", "bus": "DE", "p_set": 1.0},
                {
                    "component_type": "Generator",
                    "name": "solar",
                    "bus": "DE",
                    "p_nom_extendable": True,
                    "p_max_pu": (0.0, 0.5, 1.0, 0.2),
                    "capital_cost": 10.0,
                    "marginal_cost": 0.01,
                },
                {
                    "component_type": "Generator",
                    "name": "gas",
                    "bus": "DE",
                    "carrier": gas_carrier,
                    "p_nom_extendable": True,
                    "capital_cost": 5.0,
                    "marginal_cost": gas_cost,
                },
                *extra,
            ],
        }
    )
    if not labels:
        return model
    model.set_dimensions(
        [
            NetworkDimension(
                name="scenario",
                labels=tuple(
                    DimensionLabel(key=key, name=name) for key, (name, _) in labels.items()
                ),
                data={"weight": tuple(weight for _, weight in labels.values())},
            )
        ]
    )
    gas = model.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert gas is not None
    gas.set_parameter(
        Parameter(
            attribute="marginal_cost[scenario=high]",
            value_kind=ValueKind.CONSTANT,
            values=(100.0,),
        ),
        check_capability=False,
    )
    return model


def _request_for(
    model: NetworkModel,
    *,
    method: str = "optimize",
    params: dict[str, Any] | None = None,
    keeps_run_values: bool = False,
) -> SolveRequest:
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    return SolveRequest(
        "run-1",
        params or {},
        source,
        NetworkHandover(
            store,
            topology=ObjectKey("out/topology.json"),
            series=ObjectKey("out/series.parquet"),
            run_values=ObjectKey("out/run_values.parquet") if keeps_run_values else None,
        ),
        method=method,
    )


def _solve(model: NetworkModel, **arguments: Any) -> NetworkHandover:
    solver = PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore()))
    return solver.solve(_request_for(model, **arguments))


def _topology_of(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _constants_of(handover: NetworkHandover) -> dict[tuple[str, str, str], float]:
    return {
        (held["component_type"], held["component_name"], held["attribute"]): held["values"][0]
        for held in _topology_of(handover)["parameters"]
    }


def _series_of(handover: NetworkHandover) -> dict[tuple[str, str, str], list[float]]:
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT component_type, component_name, attribute, "
            "list(value ORDER BY timestep_index) FROM read_parquet('handover://series') "
            "GROUP BY ALL"
        ).fetchall()
    return {
        (component_type, name, attribute): values
        for component_type, name, attribute, values in found
    }


@pytest.fixture(scope="module")
def solved() -> NetworkHandover:
    return _solve(_gas_price_network())


def test_one_solve_covers_every_stochastic_scenario(solved: NetworkHandover) -> None:
    assert _topology_of(solved)["metadata"][OBJECTIVE] == pytest.approx(139.03)


def test_a_whole_horizon_result_is_a_member_of_each_stochastic_scenario(
    solved: NetworkHandover,
) -> None:
    constants = _constants_of(solved)

    assert constants[("Generator", "solar", "p_nom_opt[scenario=low]")] == pytest.approx(5.0)
    assert constants[("Generator", "solar", "p_nom_opt[scenario=high]")] == pytest.approx(5.0)
    assert constants[("Generator", "gas", "p_nom_opt[scenario=high]")] == pytest.approx(1.0)
    assert [key for key in constants if "[" not in key[2]] == []


def test_a_result_series_is_a_member_of_each_stochastic_scenario(solved: NetworkHandover) -> None:
    series = _series_of(solved)

    assert series[("Generator", "solar", "p[scenario=low]")] == pytest.approx([0, 1, 1, 1])
    assert series[("Generator", "gas", "p[scenario=high]")] == pytest.approx([1, 0, 0, 0])
    assert series[("Bus", "DE", "marginal_price[scenario=low]")] != pytest.approx(
        series[("Bus", "DE", "marginal_price[scenario=high]")]
    )
    assert [key for key in series if "[" not in key[2]] == []


def test_a_solve_with_no_global_constraint_reports_each_shadow_price(
    solved: NetworkHandover,
) -> None:
    assert ("Generator", "gas", "mu_upper[scenario=low]") in _series_of(solved)
    assert STOCHASTIC_SHADOW_PRICES_NOT_REPORTED not in _topology_of(solved)["metadata"]


def test_a_single_stochastic_scenario_solves_as_the_network_that_holds_its_values() -> None:
    # Arrange
    alone = _gas_price_network(labels={"high": ("Only", 1.0)})
    plain = _gas_price_network(labels={}, gas_cost=100.0)

    # Act
    written = _solve(alone)

    # Assert
    expected = _topology_of(_solve(plain))["metadata"][OBJECTIVE]
    assert _topology_of(written)["metadata"][OBJECTIVE] == pytest.approx(expected)
    assert {key[2] for key in _constants_of(written) if key[2].startswith("p_nom_opt")} == {
        "p_nom_opt[scenario=high]"
    }


def test_display_names_with_punctuation_or_that_differ_by_case_alone_solve() -> None:
    # Arrange
    model = _gas_price_network(
        labels={"low": ("Gas, low [2030]", 0.4), "high": ("gas, low [2030]", 0.6)}
    )

    # Act
    written = _solve(model)

    # Assert
    assert _topology_of(written)["metadata"][OBJECTIVE] == pytest.approx(139.03)
    constants = _constants_of(written)
    assert constants[("Generator", "gas", "p_nom_opt[scenario=low]")] == pytest.approx(1.0)
    assert constants[("Generator", "gas", "p_nom_opt[scenario=high]")] == pytest.approx(1.0)


def test_a_stochastic_solve_writes_each_measure_once_for_each_scenario() -> None:
    written = _solve(_gas_price_network(), keeps_run_values=True)

    with open_connection(written, None) as connection:
        rows = connection.execute(
            "SELECT coordinates, sum(value) FROM read_parquet('handover://run_values') "
            "WHERE name = 'opex' AND timestep_index IS NULL GROUP BY ALL ORDER BY ALL"
        ).fetchall()
    assert rows == [
        ("scenario=high", pytest.approx(100.03)),
        ("scenario=low", pytest.approx(60.03)),
    ]


def test_a_stochastic_network_with_a_cycle_of_lines_solves() -> None:
    # Arrange
    lines = [
        {
            "component_type": "Line",
            "name": f"{start}-{end}",
            "bus0": start,
            "bus1": end,
            "x": 0.1,
            "s_nom": 10.0,
        }
        for start, end in (("DE", "FR"), ("FR", "NL"), ("NL", "DE"))
    ]
    model = _gas_price_network(
        {"component_type": "Bus", "name": "FR"}, {"component_type": "Bus", "name": "NL"}, *lines
    )

    # Act
    written = _solve(model)

    # Assert
    assert _topology_of(written)["metadata"][OBJECTIVE] == pytest.approx(139.03)
    assert ("Line", "DE-FR", "p0[scenario=high]") in _series_of(written)


def _three_zone_network(*, demand: float, high_demand: float | None = None) -> NetworkModel:
    """A gas generator at DE, a line from DE to FR, a link from FR to NL that loses a tenth,
    and a load of ``demand`` at NL. With ``high_demand`` the stochastic scenarios are
    ``low`` and ``high``, and the load is ``high_demand`` in ``high``. No capacity is
    sized, so each stochastic scenario dispatches as the network that holds its values."""
    model = NetworkModel.model_validate(
        {
            "name": "three-zone",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("t0", "t1"),
            "components": [
                *({"component_type": "Bus", "name": name} for name in ("DE", "FR", "NL")),
                {
                    "component_type": "Generator",
                    "name": "gas",
                    "bus": "DE",
                    "p_nom": 10.0,
                    "marginal_cost": 60.0,
                },
                {
                    "component_type": "Line",
                    "name": "DE-FR",
                    "bus0": "DE",
                    "bus1": "FR",
                    "x": 0.1,
                    "s_nom": 10.0,
                },
                {
                    "component_type": "Link",
                    "name": "FR-NL",
                    "bus0": "FR",
                    "bus1": "NL",
                    "p_nom": 10.0,
                    "efficiency": 0.9,
                },
                {"component_type": "Load", "name": "demand", "bus": "NL", "p_set": demand},
            ],
        }
    )
    if high_demand is None:
        return model
    model.set_dimensions(
        [
            NetworkDimension(
                name="scenario",
                labels=tuple(
                    DimensionLabel(key=key, name=name) for key, (name, _) in _LABELS.items()
                ),
                data={"weight": tuple(weight for _, weight in _LABELS.values())},
            )
        ]
    )
    load = model.find_component(ComponentKey(name="demand", component_type="Load"))
    assert load is not None
    load.set_parameter(
        Parameter(
            attribute="p_set[scenario=high]", value_kind=ValueKind.CONSTANT, values=(high_demand,)
        ),
        check_capability=False,
    )
    return model


def test_each_stochastic_scenarios_bus_injection_is_that_of_the_network_with_its_values() -> None:
    # Arrange
    stochastic = _three_zone_network(demand=0.9, high_demand=1.8)
    plain = {
        key: _three_zone_network(demand=demand) for key, demand in (("low", 0.9), ("high", 1.8))
    }

    # Act
    series = _series_of(_solve(stochastic))

    # Assert
    for key, model in plain.items():
        expected = _series_of(_solve(model))
        for bus in ("DE", "FR", "NL"):
            assert series[("Bus", bus, f"p[scenario={key}]")] == pytest.approx(
                expected[("Bus", bus, "p")]
            )
    assert series[("Bus", "DE", "p[scenario=low]")] == pytest.approx([1.0, 1.0])
    assert series[("Bus", "FR", "p[scenario=high]")] == pytest.approx([-2.0, -2.0])
    assert series[("Bus", "NL", "p[scenario=high]")] == pytest.approx([0.0, 0.0])


def test_a_bus_with_nothing_at_it_injects_nothing_in_each_stochastic_scenario() -> None:
    # Arrange
    model = NetworkModel.model_validate(
        {
            "name": "lines-alone",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("t0", "t1"),
            "components": [
                {"component_type": "Bus", "name": "DE"},
                {"component_type": "Bus", "name": "FR"},
                {
                    "component_type": "Line",
                    "name": "DE-FR",
                    "bus0": "DE",
                    "bus1": "FR",
                    "x": 0.1,
                    # pypsa builds no objective for a network in which nothing has a cost.
                    "s_nom_extendable": True,
                    "capital_cost": 1.0,
                },
            ],
        }
    )
    plain = _series_of(_solve(model))
    model.set_dimensions(
        [
            NetworkDimension(
                name="scenario",
                labels=(
                    DimensionLabel(key="low", name="Low"),
                    DimensionLabel(key="high", name="High"),
                ),
                data={"weight": (0.4, 0.6)},
            )
        ]
    )

    # Act
    series = _series_of(_solve(model))

    # Assert
    assert plain[("Bus", "DE", "p")] == [0.0, 0.0]
    assert series[("Bus", "DE", "p[scenario=low]")] == [0.0, 0.0]
    assert series[("Bus", "FR", "p[scenario=high]")] == [0.0, 0.0]


@pytest.fixture(scope="module")
def limited() -> NetworkHandover:
    return _solve(_gas_price_network(*_GAS_LIMIT, gas_carrier="gas"))


class TestAGlobalConstraint:
    def test_the_solve_succeeds_and_says_which_shadow_prices_it_leaves_out(
        self, limited: NetworkHandover
    ) -> None:
        metadata = _topology_of(limited)["metadata"]

        assert "global constraint" in metadata[STOCHASTIC_SHADOW_PRICES_NOT_REPORTED]

    def test_no_shadow_price_of_a_limit_is_written(self, limited: NetworkHandover) -> None:
        written = [*_constants_of(limited), *_series_of(limited)]

        assert [key for key in written if key[2].startswith("mu")] == []

    def test_the_bus_prices_are_still_written(self, limited: NetworkHandover) -> None:
        assert ("Bus", "DE", "marginal_price[scenario=low]") in _series_of(limited)

    def test_no_result_of_the_global_constraint_is_written(self, limited: NetworkHandover) -> None:
        metadata = _topology_of(limited)["metadata"]

        assert [key for key in metadata if key.startswith("global:")] == []


def test_a_solve_with_no_dual_at_all_does_not_say_it_reports_the_bus_prices() -> None:
    unit = {
        "component_type": "Generator",
        "name": "unit",
        "bus": "DE",
        "p_nom": 1.0,
        "marginal_cost": 200.0,
        "committable": True,
    }

    written = _solve(_gas_price_network(*_GAS_LIMIT, unit, gas_carrier="gas"))

    metadata = _topology_of(written)["metadata"]
    assert "duals_not_reported" in metadata
    assert STOCHASTIC_SHADOW_PRICES_NOT_REPORTED not in metadata
    assert [key for key in _series_of(written) if key[2].startswith("marginal_price")] == []


def test_a_custom_constraint_is_refused_as_invalid() -> None:
    # Arrange
    model = _gas_price_network().model_copy(
        update={"constraints": [{"name": "gas_floor", "expression": "sum(Generator.p_nom) >= 2"}]}
    )

    # Act / Assert
    with pytest.raises(SolveError, match="stochastic scenarios and custom constraints") as refused:
        _solve(model)
    assert refused.value.reason is FailureReason.INVALID


@pytest.mark.parametrize("method", ["pf", "fix_optimal_capacities", "fix_optimal_dispatch"])
def test_a_method_other_than_optimize_is_refused_as_invalid(method: str) -> None:
    with pytest.raises(SolveError, match="stochastic scenarios") as refused:
        _solve(_gas_price_network(), method=method)
    assert refused.value.reason is FailureReason.INVALID


@pytest.mark.parametrize("option", ["fix_optimal_capacities", "fix_optimal_dispatch"])
def test_a_ticked_fix_is_refused_as_invalid_before_the_solve(option: str) -> None:
    with pytest.raises(
        SolveError, match=f"{option} cannot run on a network that holds stochastic scenarios"
    ) as refused:
        _solve(_gas_price_network(), params={option: True})
    assert refused.value.reason is FailureReason.INVALID


def test_measures_of_a_stochastic_version_are_written_for_each_scenario() -> None:
    # Arrange
    store = InMemoryObjectStore()
    version = NetworkHandover(
        store,
        topology=ObjectKey("version/topology.json"),
        series=ObjectKey("version/series.parquet"),
        run_values=ObjectKey("version/run_values.parquet"),
    )
    write_input_handover(version, _gas_price_network())
    solver = PyPSASolver(SolverDependencies(object_store=store))

    # Act
    solver.write_measures(MeasuresRequest("measures-1", frozenset({"supply"}), version))

    # Assert
    with open_connection(version, None) as connection:
        rows = connection.execute(
            "SELECT DISTINCT coordinates FROM read_parquet('handover://run_values') ORDER BY ALL"
        ).fetchall()
    assert rows == [("scenario=high",), ("scenario=low",)]


def _priced_network() -> NetworkModel:
    """One bus with 5 MW at a cost of 10 and 100 MW at a cost of 100, so its price is 10 at
    the first timestep and 100 at the second in both stochastic scenarios. PyPSA holds
    each price times the scenario's weight of 0.5. The load is 1 then 9 in ``low`` and 4
    then 8 in ``high``."""
    model = NetworkModel.model_validate(
        {
            "name": "priced",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("t0", "t1"),
            "components": [
                {"component_type": "Bus", "name": "b"},
                {"component_type": "Load", "name": "demand", "bus": "b", "p_set": (1.0, 9.0)},
                {
                    "component_type": "Generator",
                    "name": "cheap",
                    "bus": "b",
                    "p_nom": 5.0,
                    "marginal_cost": 10.0,
                },
                {
                    "component_type": "Generator",
                    "name": "dear",
                    "bus": "b",
                    "p_nom": 100.0,
                    "marginal_cost": 100.0,
                },
            ],
        }
    )
    model.set_dimensions(
        [
            NetworkDimension(
                name="scenario",
                labels=(
                    DimensionLabel(key="low", name="Low"),
                    DimensionLabel(key="high", name="High"),
                ),
                data={"weight": (0.5, 0.5)},
            )
        ]
    )
    demand = model.find_component(ComponentKey(name="demand", component_type="Load"))
    assert demand is not None
    demand.set_parameter(
        Parameter(
            attribute="p_set[scenario=high]",
            value_kind=ValueKind.SERIES,
            values=(4.0, 8.0),
        ),
        check_capability=False,
    )
    return model


def test_a_load_weighted_price_weights_by_the_load_of_its_own_stochastic_scenario() -> None:
    # Act
    solved = _solve(_priced_network(), keeps_run_values=True)

    # Assert
    with open_connection(solved, None) as connection:
        rows = connection.execute(
            "SELECT coordinates, value FROM read_parquet('handover://run_values') "
            "WHERE name = 'load_weighted_price'"
        ).fetchall()
    assert dict(rows) == pytest.approx({"scenario=low": 910 / 10, "scenario=high": 840 / 12})
