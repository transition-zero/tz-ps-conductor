from __future__ import annotations

from collections.abc import Callable, Collection, Iterator
from pathlib import Path
from typing import TYPE_CHECKING, Any

import duckdb
import pandas as pd
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import NetworkModel, ObjectKey, TimestepWindow
from tz_ps_ports import NetworkHandover, SolveLimits, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import WideFrame, open_run_value_parts
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.three_node import (
    THREE_NODE_TIMESTEPS,
    build_three_node_components,
)

if TYPE_CHECKING:
    import pypsa


def _three_node_network(
    *constraints: tuple[str, str], extra: tuple[dict[str, Any], ...] = ()
) -> NetworkModel:
    return NetworkModel.model_validate(
        {
            "name": "three-node",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": list(THREE_NODE_TIMESTEPS),
            "components": [*build_three_node_components(), *extra],
            "constraints": [
                {"name": name, "expression": expression} for name, expression in constraints
            ],
        }
    )


@pytest.fixture(scope="session")
def build_three_node_network() -> Callable[..., NetworkModel]:
    """VIC and SA with gas, wind, solar and a battery, as ``_three_node_components`` says,
    holding the constraints given as (name, expression) pairs."""
    return _three_node_network


def _solve(model: NetworkModel) -> NetworkHandover:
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


@pytest.fixture(scope="session")
def solve_in_memory() -> Callable[[NetworkModel], NetworkHandover]:
    return _solve


def _build_measure_frame(
    network: pypsa.Network,
    names: Collection[str] | None = None,
    limits: SolveLimits | None = None,
) -> pd.DataFrame:
    """Every run value row the measures write. More than one window leaves ``network`` set to
    the last."""
    from tz_ps_solver_pypsa._measures import (
        MeasuredNetwork,
        build_held_series,
        write_measure_values,
    )

    with duckdb.connect() as connection, open_run_value_parts(connection, limits) as parts:
        write_measure_values(
            MeasuredNetwork(network, build_held_series(network), limits), parts, names
        )
        if not parts.paths:
            return pd.DataFrame(columns=["kind", "name", "component_type", "component_name"])
        paths = [str(path) for path in parts.paths]
        frame = duckdb.connect().execute("SELECT * FROM read_parquet(?)", [paths]).df()
    return frame.astype({"timestep_index": "Int32"})


@pytest.fixture(scope="session")
def build_measure_frame() -> Callable[..., pd.DataFrame]:
    return _build_measure_frame


_QUERY_LIMIT_BYTES = 256 * 1024**2


@pytest.fixture
def limits_of_one_timestep(tmp_path: Path) -> SolveLimits:
    """Too little room for even one timestep's rows, so each window holds one timestep."""
    return SolveLimits(_QUERY_LIMIT_BYTES, tmp_path / "spill", _QUERY_LIMIT_BYTES + 1)


@pytest.fixture
def recorded_windows(monkeypatch: pytest.MonkeyPatch) -> list[TimestepWindow]:
    """Every window the measures writer reads, in order."""
    from tz_ps_solver_pypsa._measures import MeasuredNetwork

    recorded: list[TimestepWindow] = []
    iterate = MeasuredNetwork.iterate_window_frames

    def iterate_and_record(
        measured: MeasuredNetwork, window: TimestepWindow
    ) -> Iterator[WideFrame]:
        recorded.append(window)
        return iterate(measured, window)

    monkeypatch.setattr(MeasuredNetwork, "iterate_window_frames", iterate_and_record)
    return recorded


def _build_weighted_network() -> NetworkModel:
    """Weighted 3.0 at most snapshots and unlike the default 1.0 at the rest, with a line
    that congests, so each price, each rent and each weighting differs between windows."""
    return NetworkModel.model_validate(
        {
            "name": "windowed",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1", "t2", "t3", "t4", "t5"],
            "snapshot_weightings": {
                "objective": [3.0, 3.0, 1.5, 3.0, 2.0, 3.0],
                "generators": [3.0, 2.5, 3.0, 3.0, 0.5, 3.0],
            },
            "components": [
                {"component_type": "Bus", "name": "north"},
                {"component_type": "Bus", "name": "south"},
                {
                    "component_type": "Load",
                    "name": "south_load",
                    "bus": "south",
                    "p_set": [40.0, 90.0, 30.0, 70.0, 20.0, 60.0],
                },
                {
                    "component_type": "Load",
                    "name": "north_load",
                    "bus": "north",
                    "p_set": [10.0, 15.0, 5.0, 20.0, 10.0, 5.0],
                },
                {
                    "component_type": "Generator",
                    "name": "north_wind",
                    "bus": "north",
                    "p_nom_extendable": True,
                    "capital_cost": 20.0,
                    "marginal_cost": 1.0,
                    "p_max_pu": [0.9, 0.2, 0.7, 0.4, 1.0, 0.1],
                },
                {
                    "component_type": "Generator",
                    "name": "south_gas",
                    "bus": "south",
                    "p_nom": 200.0,
                    "marginal_cost": 70.0,
                },
                {
                    "component_type": "Line",
                    "name": "tie",
                    "bus0": "north",
                    "bus1": "south",
                    "x": 0.1,
                    "s_nom": 35.0,
                },
                {
                    "component_type": "Store",
                    "name": "north_store",
                    "bus": "north",
                    "e_nom": 30.0,
                    "e_cyclic": True,
                    "marginal_cost_storage": 0.5,
                },
                {
                    "component_type": "StorageUnit",
                    "name": "south_battery",
                    "bus": "south",
                    "p_nom": 10.0,
                    "max_hours": 2.0,
                    "cyclic_state_of_charge": True,
                },
            ],
        }
    )


@pytest.fixture(scope="session")
def build_weighted_network() -> Callable[[], NetworkModel]:
    return _build_weighted_network


def _build_committable_network() -> NetworkModel:
    """The unit runs at no less than 30 MW, so it stops at each demand of 10 MW and starts
    at each of 80 MW: two starts at 300 and two stops at 200, one in each window."""
    return NetworkModel.model_validate(
        {
            "name": "committable",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1", "t2", "t3"],
            "snapshot_weightings": {"objective": [2.0, 3.0, 1.0, 4.0]},
            "components": [
                {"component_type": "Bus", "name": "b"},
                {
                    "component_type": "Load",
                    "name": "demand",
                    "bus": "b",
                    "p_set": [10.0, 80.0, 10.0, 80.0],
                },
                {
                    "component_type": "Generator",
                    "name": "backup",
                    "bus": "b",
                    "p_nom": 200.0,
                    "marginal_cost": 100.0,
                },
                {
                    "component_type": "Generator",
                    "name": "unit",
                    "bus": "b",
                    "committable": True,
                    "p_nom": 100.0,
                    "p_min_pu": 0.3,
                    "start_up_cost": 300.0,
                    "shut_down_cost": 200.0,
                },
            ],
        }
    )


@pytest.fixture(scope="session")
def build_committable_network() -> Callable[[], NetworkModel]:
    return _build_committable_network
