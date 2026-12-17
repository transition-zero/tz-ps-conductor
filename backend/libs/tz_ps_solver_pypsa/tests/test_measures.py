"""Each measure a PyPSA solve stores agrees with PyPSA's own statistics for the same run."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import COMPUTED_MEASURES_KEY, NetworkModel
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_solver_pypsa._measures import build_measure_values
from tz_ps_solver_support import open_connection

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

MEASURES = (
    "optimal_capacity",
    "installed_capacity",
    "supply",
    "withdrawal",
    "capex",
    "opex",
    "revenue",
)

OVER_TIME = ("supply", "withdrawal", "opex", "revenue")

CAPACITIES = ("optimal_capacity", "installed_capacity")

COMMITMENT_OPEX = ("start_up_opex", "shut_down_opex")

ENERGY_CAPACITIES = ("optimal_energy_capacity", "installed_energy_capacity")

SOLVE_NOISE = 1e-4
"""The stored values and PyPSA's come from two solves. A branch's revenue at each port is
thousands, and the ports cancel to a total near zero, where the solves differ by 1e-5."""


def _statistics_of(model: NetworkModel) -> pypsa.Network:
    network = build_pypsa_network(model)
    network.optimize(include_objective_constant=False)
    return network


def _read(handover: NetworkHandover, query: str, *parameters: Any) -> list[tuple[Any, ...]]:
    with open_connection(handover, None) as connection:
        return connection.execute(query, list(parameters)).fetchall()


@pytest.fixture(scope="module")
def solved(
    request: pytest.FixtureRequest,
) -> tuple[NetworkHandover, pypsa.Network]:
    build: Callable[..., NetworkModel] = request.getfixturevalue("build_three_node_network")
    solve: Callable[[NetworkModel], NetworkHandover] = request.getfixturevalue("solve_in_memory")
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return solve(build()), _statistics_of(build())


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_s_total_matches_pypsa_s_statistics(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    expected = getattr(network.statistics, measure)(
        groupby=False, nice_names=False, drop_zero=False
    ).dropna()
    if measure in CAPACITIES:
        expected = expected.drop("Store", level="component")

    # Act
    stored = _read(
        handover,
        "SELECT component_type, component_name, sum(value) "
        "FROM read_parquet('handover://run_values') "
        "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL GROUP BY ALL",
        measure,
    )

    # Assert
    assert {(row[0], row[1]): row[2] for row in stored} == pytest.approx(
        {key: float(value) for key, value in expected.items()}, abs=SOLVE_NOISE
    )
    assert sum(row[2] for row in stored) == pytest.approx(float(expected.sum()), abs=SOLVE_NOISE)


@requires_pypsa
@pytest.mark.parametrize("measure", OVER_TIME)
def test_an_over_time_measure_s_timesteps_match_pypsa_s_statistics(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    statistic = getattr(network.statistics, measure)
    held = statistic(groupby=False, nice_names=False, drop_zero=False).dropna().index
    over_time = statistic(groupby=False, aggregate_time=False, nice_names=False)
    expected = {
        (component_type, name, position): float(value)
        for (component_type, name), row in over_time.loc[over_time.index.isin(held)]
        .fillna(0.0)
        .iterrows()
        for position, value in enumerate(row)
    }

    # Act
    stored = _read(
        handover,
        "SELECT component_type, component_name, timestep_index, sum(value) "
        "FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NOT NULL GROUP BY ALL",
        measure,
    )

    # Assert
    assert {(row[0], row[1], row[2]): row[3] for row in stored} == pytest.approx(
        expected, abs=SOLVE_NOISE
    )


@requires_pypsa
@pytest.mark.parametrize("measure", ["optimal_capacity", "installed_capacity", "capex"])
def test_a_static_measure_holds_its_total_alone(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    handover, _ = solved

    found = _read(
        handover,
        "SELECT count(*) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NOT NULL",
        measure,
    )

    assert found == [(0,)]


@requires_pypsa
def test_a_generator_that_did_not_run_has_a_supply_of_zero(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT value FROM read_parquet('handover://run_values') "
        "WHERE name = 'supply' AND component_name = 'vic_gas' AND timestep_index IS NULL",
    )

    # Assert
    assert found == [(0.0,)]


@requires_pypsa
@pytest.mark.parametrize("measure", CAPACITIES)
def test_a_store_has_no_capacity_row_since_its_capacity_is_energy(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT count(*) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND component_type = 'Store'",
        measure,
    )

    # Assert
    assert found == [(0,)]


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_by_bus_matches_pypsa_s_statistics_by_bus(
    solved: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved
    statistic = getattr(network.statistics, measure)
    by_bus = statistic(groupby=["bus"], nice_names=False, drop_zero=False)
    if measure in CAPACITIES:
        by_bus = by_bus.drop("Store", level="component")
    expected = by_bus.groupby(level="bus").sum()

    # Act
    stored = _read(
        handover,
        "SELECT bus, sum(value) FROM read_parquet('handover://run_values') "
        "WHERE name = ? AND timestep_index IS NULL GROUP BY bus",
        measure,
    )

    # Assert
    assert dict(stored) == pytest.approx(
        {bus: float(value) for bus, value in expected.items()}, abs=SOLVE_NOISE
    )


@requires_pypsa
def test_the_frame_holds_each_text_column_as_one_categorical(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    _, network = solved

    # Act
    frame = build_measure_values(network)

    # Assert
    texts = ("kind", "name", "component_type", "component_name", "bus")
    assert {column: str(frame[column].dtype) for column in texts} == dict.fromkeys(
        texts, "category"
    )


@requires_pypsa
def test_a_solve_names_every_measure_it_computed_one_with_no_rows_included(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    handover, _ = solved

    found = _read(
        handover,
        "SELECT decode(value) FROM parquet_kv_metadata('handover://run_values') "
        "WHERE decode(key) = ?",
        COMPUTED_MEASURES_KEY,
    )

    assert set(found[0][0].split(",")) == {
        *MEASURES,
        *COMMITMENT_OPEX,
        *ENERGY_CAPACITIES,
        "congestion_rent",
        "load_weighted_price",
    }


def test_a_solve_computes_every_measure_pypsa_declares(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    handover, _ = solved

    found = _read(
        handover,
        "SELECT decode(value) FROM parquet_kv_metadata('handover://run_values') "
        "WHERE decode(key) = ?",
        COMPUTED_MEASURES_KEY,
    )

    assert set(found[0][0].split(",")) == {measure.name for measure in PyPSAFramework().measures}


@requires_pypsa
@pytest.mark.parametrize("measure", CAPACITIES)
def test_a_capacity_in_mw_declares_every_branch_and_one_port_type_but_store(
    measure: str,
) -> None:
    network = pypsa.Network()
    expected = frozenset(network.branch_components | network.one_port_components) - {"Store"}

    declared = PyPSAFramework().find_measure(measure)

    assert declared is not None
    assert declared.component_types == expected


_STORAGE_UNIT = {
    "component_type": "StorageUnit",
    "name": "vic_hydro",
    "bus": "VIC",
    "p_nom": 50.0,
    "max_hours": 4.0,
}


@pytest.fixture(scope="module")
def solved_with_storage_unit(
    request: pytest.FixtureRequest,
) -> tuple[NetworkHandover, pypsa.Network]:
    build: Callable[..., NetworkModel] = request.getfixturevalue("build_three_node_network")
    solve: Callable[[NetworkModel], NetworkHandover] = request.getfixturevalue("solve_in_memory")
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return solve(build(extra=(_STORAGE_UNIT,))), _statistics_of(build(extra=(_STORAGE_UNIT,)))


@requires_pypsa
@pytest.mark.parametrize("measure", ENERGY_CAPACITIES)
def test_an_energy_capacity_holds_each_store_and_storage_unit_in_mwh(
    solved_with_storage_unit: tuple[NetworkHandover, pypsa.Network], measure: str
) -> None:
    # Arrange
    handover, network = solved_with_storage_unit
    expected = getattr(network.statistics, measure.replace("_energy", ""))(
        components=["Store", "StorageUnit"],
        storage=True,
        groupby=False,
        nice_names=False,
        drop_zero=False,
    )

    # Act
    stored = _read(
        handover,
        "SELECT component_type, component_name, sum(value) "
        "FROM read_parquet('handover://run_values') "
        "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL GROUP BY ALL",
        measure,
    )

    # Assert
    assert {(row[0], row[1]): row[2] for row in stored} == pytest.approx(
        {key: float(value) for key, value in expected.items()}, abs=SOLVE_NOISE
    )
    assert {row[1] for row in stored} == {"vic_battery", "vic_hydro"}


@requires_pypsa
def test_the_battery_s_optimal_energy_capacity_is_88_889_mwh(
    solved: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved

    # Act
    found = _read(
        handover,
        "SELECT sum(value) FROM read_parquet('handover://run_values') "
        "WHERE name = 'optimal_energy_capacity' AND component_name = 'vic_battery'",
    )

    # Assert
    assert found[0][0] == pytest.approx(88.889, abs=1e-3)


@requires_pypsa
def test_a_storage_unit_s_energy_capacity_is_its_power_times_its_max_hours(
    solved_with_storage_unit: tuple[NetworkHandover, pypsa.Network],
) -> None:
    # Arrange
    handover, _ = solved_with_storage_unit

    # Act
    found = _read(
        handover,
        "SELECT name, sum(value) FROM read_parquet('handover://run_values') "
        "WHERE component_name = 'vic_hydro' AND name LIKE '%energy_capacity' GROUP BY name",
    )

    # Assert
    assert dict(found) == pytest.approx(
        {"optimal_energy_capacity": 200.0, "installed_energy_capacity": 200.0}
    )


UNROUNDED = 1e-12

SUMMED = 1e-9


@pytest.fixture(scope="module")
def fractional() -> pypsa.Network:
    """Every solved number here has more than five decimal places, and the weightings differ
    at each snapshot, so a value rounded before or after weighting misses its exact one."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    weightings = (1.5, 2.5, 0.75)
    return _statistics_of(
        NetworkModel.model_validate(
            {
                "name": "fractional",
                "framework_name": FRAMEWORK_NAME,
                "timesteps": ["t0", "t1", "t2"],
                "snapshot_weightings": {"objective": weightings, "generators": weightings},
                "components": [
                    {"component_type": "Bus", "name": "b"},
                    {
                        "component_type": "Load",
                        "name": "demand",
                        "bus": "b",
                        "p_set": [1 / 3, 2 / 7, 5 / 9],
                    },
                    {
                        "component_type": "Generator",
                        "name": "unit",
                        "bus": "b",
                        "p_nom": 10.0,
                        "marginal_cost": 1 / 7,
                    },
                ],
            }
        )
    )


def _read_frame(frame: pd.DataFrame, measure: str, *, is_total: bool) -> pd.Series:
    rows = frame.loc[(frame["name"] == measure) & frame["timestep_index"].isna().eq(is_total)]
    return rows.groupby(["component_type", "component_name"], observed=True)["value"].sum()


@requires_pypsa
@pytest.mark.parametrize("measure", MEASURES)
def test_each_measure_s_total_is_pypsa_s_unrounded_value(
    fractional: pypsa.Network, measure: str
) -> None:
    # Arrange
    expected = getattr(fractional.statistics, measure)(
        groupby=False, nice_names=False, drop_zero=False, round=0
    ).dropna()
    if measure in CAPACITIES:
        expected = expected.drop("Store", level="component", errors="ignore")

    # Act
    totals = _read_frame(build_measure_values(fractional), measure, is_total=True)

    # Assert
    assert totals.to_dict() == pytest.approx(
        {key: float(value) for key, value in expected.items()}, rel=0, abs=UNROUNDED
    )


@requires_pypsa
@pytest.mark.parametrize("measure", OVER_TIME)
def test_an_over_time_measure_s_timesteps_add_up_to_its_total(
    fractional: pypsa.Network, measure: str
) -> None:
    # Arrange
    frame = build_measure_values(fractional)

    # Act
    summed = _read_frame(frame, measure, is_total=False)

    # Assert
    assert summed.to_dict() == pytest.approx(
        _read_frame(frame, measure, is_total=True).to_dict(), rel=0, abs=SUMMED
    )


@pytest.fixture(scope="module")
def priced() -> pypsa.Network:
    """The price is 10 at t0 and 50 after it. The three ways to weight it give 47.142857
    by the objective weighting and the withdrawal, 43.333333 by the objective weighting
    alone, and 38.0 by the generators weighting and the withdrawal."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return _statistics_of(
        NetworkModel.model_validate(
            {
                "name": "priced",
                "framework_name": FRAMEWORK_NAME,
                "timesteps": ["t0", "t1", "t2"],
                "snapshot_weightings": {"objective": (1, 2, 3), "generators": (3, 2, 1)},
                "components": [
                    {"component_type": "Bus", "name": "b"},
                    {"component_type": "Load", "name": "demand", "bus": "b", "p_set": [10, 20, 30]},
                    {
                        "component_type": "Generator",
                        "name": "cheap",
                        "bus": "b",
                        "p_nom": 15.0,
                        "marginal_cost": 10.0,
                    },
                    {
                        "component_type": "Generator",
                        "name": "dear",
                        "bus": "b",
                        "p_nom": 100.0,
                        "marginal_cost": 50.0,
                    },
                ],
            }
        )
    )


@requires_pypsa
def test_a_bus_s_load_weighted_price_weights_by_the_objective_and_the_withdrawal(
    priced: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(priced)

    # Assert
    rows = frame.loc[frame["name"] == "load_weighted_price"]
    assert [
        (row.component_type, row.component_name, row.bus, row.timestep_index)
        for row in rows.itertuples()
    ] == [("Bus", "b", "b", pd.NA)]
    assert rows["value"].iloc[0] == pytest.approx(330 / 7, rel=0, abs=UNROUNDED)


@requires_pypsa
def test_a_load_weighted_price_is_pypsa_s_unrounded_value(fractional: pypsa.Network) -> None:
    # Arrange
    expected = fractional.statistics.prices(weighting="load", round=0)

    # Act
    totals = _read_frame(build_measure_values(fractional), "load_weighted_price", is_total=True)

    # Assert
    assert totals.to_dict() == pytest.approx(
        {("Bus", bus): float(value) for bus, value in expected.items()}, rel=0, abs=UNROUNDED
    )


@pytest.fixture(scope="module")
def priced_by_scenario() -> pypsa.Network:
    """One bus whose price is 10 at the first snapshot and 100 at the second in both
    stochastic scenarios. PyPSA holds each multiplied by the scenario's probability: 2.5 and
    25 in "low", 7.5 and 75 in "high". The load is 1 then 9 in "low" and 4 then 8 in "high",
    and the cheap generator supplies 5 of it at most."""
    return _solve_priced_by_scenario({"low": 0.25, "high": 0.75})


def _solve_priced_by_scenario(weights: dict[str, float]) -> pypsa.Network:
    logging.getLogger("linopy").setLevel(logging.WARNING)
    network = pypsa.Network()
    network.set_snapshots(range(2))
    network.add("Bus", "b")
    network.add("Generator", "cheap", bus="b", p_nom=5, marginal_cost=10)
    network.add("Generator", "dear", bus="b", p_nom=100, marginal_cost=100)
    network.add("Load", "demand", bus="b", p_set=[1.0, 9.0])
    network.set_scenarios(weights)
    network.c.loads.dynamic.p_set.loc[:, ("high", "demand")] = [4.0, 8.0]
    network.optimize(include_objective_constant=False)
    return network


_BOTH_SCENARIOS = {"low": "low", "high": "high"}


@requires_pypsa
def test_a_load_weighted_price_of_a_stochastic_scenario_is_its_own_price_and_withdrawal(
    priced_by_scenario: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(
        priced_by_scenario, names={"load_weighted_price"}, scenarios=_BOTH_SCENARIOS
    )

    # Assert
    held = {str(row.coordinates): row.value for row in frame.itertuples()}
    assert held == pytest.approx(
        {"scenario=low": 910 / 10, "scenario=high": 840 / 12}, rel=0, abs=SOLVE_NOISE
    )


@requires_pypsa
def test_a_revenue_of_a_stochastic_scenario_is_at_the_scenario_s_own_price(
    priced_by_scenario: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(priced_by_scenario, names={"revenue"}, scenarios=_BOTH_SCENARIOS)

    # Assert
    totals = frame.loc[frame["timestep_index"].isna()]
    assert {
        (str(row.coordinates), row.component_name): row.value for row in totals.itertuples()
    } == pytest.approx(
        {
            ("scenario=low", "cheap"): 1 * 10 + 5 * 100,
            ("scenario=low", "dear"): 4 * 100,
            ("scenario=low", "demand"): -(1 * 10 + 9 * 100),
            ("scenario=high", "cheap"): 4 * 10 + 5 * 100,
            ("scenario=high", "dear"): 3 * 100,
            ("scenario=high", "demand"): -(4 * 10 + 8 * 100),
        },
        rel=0,
        abs=SOLVE_NOISE,
    )
    over_time = frame.loc[frame["timestep_index"].notna() & (frame["component_name"] == "cheap")]
    assert {
        (str(row.coordinates), row.timestep_index): row.value for row in over_time.itertuples()
    } == pytest.approx(
        {
            ("scenario=low", 0): 10.0,
            ("scenario=low", 1): 500.0,
            ("scenario=high", 0): 40.0,
            ("scenario=high", 1): 500.0,
        },
        rel=0,
        abs=SOLVE_NOISE,
    )


@requires_pypsa
def test_a_stochastic_scenario_of_no_probability_holds_no_measure_made_from_its_price() -> None:
    # Arrange
    network = _solve_priced_by_scenario({"low": 1.0, "high": 0.0})

    # Act
    frame = build_measure_values(
        network, names={"load_weighted_price", "revenue", "opex"}, scenarios=_BOTH_SCENARIOS
    )

    # Assert
    held = {(str(row.name), str(row.coordinates)) for row in frame.itertuples()}
    assert held == {
        ("load_weighted_price", "scenario=low"),
        ("revenue", "scenario=low"),
        ("opex", "scenario=low"),
        ("opex", "scenario=high"),
    }
    assert np.isfinite(frame["value"].to_numpy()).all()


@pytest.fixture(scope="module")
def congested_by_scenario() -> pypsa.Network:
    """The cheap zone's price is 10 and the dear zone's is 50 while the line is full. The
    line carries its 70 MW at the first snapshot alone in "low", where the second needs 60,
    and at both in "high". The probabilities differ, so a rent divided by the other
    scenario's is wrong."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    network = pypsa.Network()
    network.set_snapshots(range(2))
    network.add("Bus", "zone_1")
    network.add("Bus", "zone_2")
    network.add("Generator", "cheap", bus="zone_1", p_nom=200, marginal_cost=10)
    network.add("Generator", "dear", bus="zone_2", p_nom=200, marginal_cost=50)
    network.add("Load", "load_2", bus="zone_2", p_set=[100.0, 60.0])
    network.add("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.1, r=0.01, s_nom=70)
    network.set_scenarios({"low": 0.25, "high": 0.75})
    network.c.loads.dynamic.p_set.loc[:, ("high", "load_2")] = [100.0, 120.0]
    network.optimize(include_objective_constant=False)
    return network


@requires_pypsa
def test_a_congestion_rent_of_a_stochastic_scenario_is_at_the_scenario_s_own_prices(
    congested_by_scenario: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(
        congested_by_scenario, names={"congestion_rent"}, scenarios=_BOTH_SCENARIOS
    )

    # Assert
    totals = frame.loc[frame["timestep_index"].isna()]
    assert totals.groupby("coordinates", observed=True)["value"].sum().to_dict() == pytest.approx(
        {"scenario=low": 70 * 40, "scenario=high": 2 * 70 * 40}, rel=0, abs=SOLVE_NOISE
    )
    over_time = frame.loc[frame["timestep_index"].notna()]
    assert over_time.groupby(["coordinates", "timestep_index"], observed=True)[
        "value"
    ].sum().to_dict() == pytest.approx(
        {
            ("scenario=low", 0): 2800.0,
            ("scenario=low", 1): 0.0,
            ("scenario=high", 0): 2800.0,
            ("scenario=high", 1): 2800.0,
        },
        rel=0,
        abs=SOLVE_NOISE,
    )


@pytest.fixture(scope="module")
def congested() -> pypsa.Network:
    """The line carries 70 MW of its 70 at t0 and t1, and 60 at t2. The price is 10 at zone_1
    throughout, and at zone_2 50, 50 and 10, so the rent is 70 * 40 * 1.5 at t0, 70 * 40 * 2
    at t1 and nothing at t2."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    return _statistics_of(
        NetworkModel.model_validate(
            {
                "name": "congested",
                "framework_name": FRAMEWORK_NAME,
                "timesteps": ["t0", "t1", "t2"],
                "snapshot_weightings": {"objective": (1.5, 2, 1), "generators": (3, 1, 2)},
                "components": [
                    {"component_type": "Bus", "name": "zone_1"},
                    {"component_type": "Bus", "name": "zone_2"},
                    {
                        "component_type": "Load",
                        "name": "load_1",
                        "bus": "zone_1",
                        "p_set": [50, 80, 40],
                    },
                    {
                        "component_type": "Load",
                        "name": "load_2",
                        "bus": "zone_2",
                        "p_set": [100, 120, 60],
                    },
                    {
                        "component_type": "Generator",
                        "name": "cheap",
                        "bus": "zone_1",
                        "p_nom": 200.0,
                        "marginal_cost": 10.0,
                    },
                    {
                        "component_type": "Generator",
                        "name": "dear",
                        "bus": "zone_2",
                        "p_nom": 200.0,
                        "marginal_cost": 50.0,
                    },
                    {
                        "component_type": "Line",
                        "name": "line_1",
                        "bus0": "zone_1",
                        "bus1": "zone_2",
                        "x": 0.1,
                        "r": 0.01,
                        "s_nom": 70.0,
                    },
                ],
            }
        )
    )


@requires_pypsa
def test_a_congested_line_s_congestion_rent_is_the_price_difference_times_its_flow(
    congested: pypsa.Network,
) -> None:
    # Act
    frame = build_measure_values(congested, ["congestion_rent"])

    # Assert
    total = _read_frame(frame, "congestion_rent", is_total=True)
    assert total.to_dict() == {("Line", "line_1"): pytest.approx(9800.0, abs=SOLVE_NOISE)}
    over_time = frame.loc[frame["timestep_index"].notna()]
    assert over_time.groupby("timestep_index", observed=True)["value"].sum().tolist() == (
        pytest.approx([4200.0, 5600.0, 0.0], abs=SOLVE_NOISE)
    )
