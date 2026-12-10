from __future__ import annotations

from collections.abc import Callable, Collection
from typing import TYPE_CHECKING, Any

import duckdb
import pandas as pd
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import NetworkModel, ObjectKey
from tz_ps_ports import NetworkHandover, SolveLimits, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_run_value_parts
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

    with open_run_value_parts(limits) as parts:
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
