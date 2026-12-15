"""A measures write reads only the series it declares, so the declaration must hold every
series PyPSA's statistics read: one left out changes a number and raises nothing."""

from __future__ import annotations

import importlib.util
import logging
from typing import Any

import duckdb
import pandas as pd
import pypsa
import pytest
from pypsa.definitions.structures import Dict
from tz_ps_solver_pypsa._measures import (
    MeasuredNetwork,
    build_held_series,
    is_measured_series,
    write_measure_values,
)
from tz_ps_solver_support import open_run_value_parts

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

_TEXT_COLUMNS = ("kind", "name", "component_type", "component_name", "bus")


class _RecordingDynamic(Dict):
    """A component's series, recording each one asked for by name, whether it is held or
    not."""

    def __init__(self, held: Dict, component_type: str, touched: set[tuple[str, str]]) -> None:
        super().__init__(held)
        dict.__setattr__(self, "_component_type", component_type)
        dict.__setattr__(self, "_touched", touched)

    def __getitem__(self, attribute: str) -> Any:
        self._touched.add((self._component_type, attribute))
        return super().__getitem__(attribute)

    def get(self, attribute: str, default: Any = None) -> Any:
        self._touched.add((self._component_type, attribute))
        return super().get(attribute, default)


def _solve_every_type() -> pypsa.Network:
    """Every type a measure holds, a committable generator and link, a link of three ports,
    and every cost type PyPSA's ``opex`` reads."""
    logging.getLogger("linopy").setLevel(logging.WARNING)
    network = pypsa.Network()
    network.set_snapshots(range(4))
    network.snapshot_weightings.loc[:, :] = 3.0
    for bus in ("a", "b", "c"):
        network.add("Bus", bus)
    network.add("Load", "demand", bus="a", p_set=[10.0, 80.0, 10.0, 80.0])
    network.add("Load", "base", bus="c", p_set=5.0)
    network.add(
        "Generator",
        "unit",
        bus="a",
        committable=True,
        p_nom=100.0,
        p_min_pu=0.3,
        marginal_cost=5.0,
        start_up_cost=300.0,
        shut_down_cost=200.0,
        stand_by_cost=1.0,
    )
    network.add(
        "Generator",
        "wind",
        bus="b",
        p_nom_extendable=True,
        capital_cost=10.0,
        marginal_cost=0.1,
        p_max_pu=[0.2, 0.9, 0.5, 0.1],
    )
    network.add("Generator", "backup", bus="c", p_nom=500.0, marginal_cost=100.0)
    network.add("Line", "ab", bus0="a", bus1="b", x=0.1, r=0.01, s_nom=30.0)
    network.add("Transformer", "bc", bus0="b", bus1="c", x=0.1, r=0.01, s_nom=50.0)
    network.add(
        "Link",
        "three_ports",
        bus0="c",
        bus1="a",
        bus2="b",
        p_nom=20.0,
        efficiency=0.9,
        efficiency2=0.05,
        marginal_cost=1.0,
    )
    network.add(
        "Link",
        "committable_link",
        bus0="a",
        bus1="c",
        p_nom=40.0,
        committable=True,
        p_min_pu=0.2,
        start_up_cost=10.0,
        shut_down_cost=5.0,
        marginal_cost=2.0,
    )
    network.add(
        "Process",
        "process",
        bus0="b",
        bus1="c",
        p_nom=10.0,
        rate0=-1.0,
        rate1=0.8,
        marginal_cost=1.0,
    )
    network.add(
        "StorageUnit",
        "battery",
        bus="a",
        p_nom=10.0,
        max_hours=2.0,
        inflow=[1.0, 2.0, 3.0, 4.0],
        spill_cost=3.0,
        marginal_cost_storage=0.5,
        cyclic_state_of_charge=True,
    )
    network.add("Store", "store", bus="b", e_nom=20.0, marginal_cost_storage=0.2, e_cyclic=True)
    network.add("ShuntImpedance", "shunt", bus="a", g=0.01)
    network.optimize(solver_name="highs")
    return network


def _set_recording_dynamics(network: pypsa.Network, touched: set[tuple[str, str]]) -> None:
    for component in network.components.values():
        component.dynamic = _RecordingDynamic(component.dynamic, component.name, touched)


@requires_pypsa
def test_every_series_pypsa_s_statistics_read_for_a_measure_is_declared() -> None:
    # Arrange
    network = _solve_every_type()
    series = build_held_series(network)
    touched: set[tuple[str, str]] = set()
    _set_recording_dynamics(network, touched)

    # Act
    with duckdb.connect() as connection, open_run_value_parts(connection, None) as parts:
        write_measure_values(MeasuredNetwork(network, series, None), parts)

    # Assert
    assert {("Generator", "start_up"), ("Link", "p2")} <= touched
    assert sorted(pair for pair in touched if not is_measured_series(*pair)) == []


@requires_pypsa
def test_every_text_column_of_a_part_holds_each_name_once_as_a_category(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    network = _solve_every_type()
    frames: list[pd.DataFrame] = []
    with duckdb.connect() as connection, open_run_value_parts(connection, None) as parts:
        monkeypatch.setattr(parts, "write_part", frames.append)

        # Act
        write_measure_values(MeasuredNetwork(network, build_held_series(network), None), parts)

    # Assert
    assert frames
    assert {str(frame[column].dtype) for frame in frames for column in _TEXT_COLUMNS} == {
        "category"
    }
