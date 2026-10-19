"""Models built to break one assumption of the import or the export, solved through the
solver and directly with Calliope."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import OBJECTIVE, NetworkModel
from tz_ps_ports import SolverDependencies
from tz_ps_solver_calliope import CalliopeSolver
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_composer.network import Network

FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "calliope"

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

_TIMESTEPS = pd.date_range("2005-01-01", periods=4, freq="h")
_DEMAND = [10.0, 20.0, 30.0, 40.0]


def _solve_directly(model: Any) -> float:
    model.build(backend="highs")
    model.solve()
    assert model.runtime.termination_condition == "optimal"
    return float(model.results[model.config.build.objective])


def _solve_through_composer(model: NetworkModel, build_solve_request: Any) -> float:
    solver = CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))
    written = solver.solve(build_solve_request(model))
    with written.open_topology_for_read() as stream:
        return float(json.loads(stream.read().decode("utf-8"))["metadata"][OBJECTIVE])


def _build_node_override() -> NetworkModel:
    """ccgt is capped at 50 at region1 and 100 at region2, so the cap at region1 binds
    and region2's dearer plant runs too."""
    network = Network("node-override", "calliope")
    network.set_timesteps([str(timestep) for timestep in _TIMESTEPS])
    network.add_component("Global", "global", ensure_feasibility=True)
    network.add_component("Node", "region1")
    network.add_component("Node", "region2")
    network.add_component(
        "Tech",
        "ccgt",
        base_tech="supply",
        flow_cap_max=100.0,
        **{"carrier_out[carriers=power]": True, "cost_flow_out[costs=monetary]": 1.0},
    )
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{"carrier_in[carriers=power]": True}
    )
    network.add_component(
        "Tech",
        "link",
        base_tech="transmission",
        link_from="region1",
        link_to="region2",
        flow_cap_max=1000.0,
        **{"carrier_in[carriers=power]": True, "carrier_out[carriers=power]": True},
    )
    network.add_component(
        "TechNode", "ccgt@region1", tech="ccgt", node="region1", flow_cap_max=50.0
    )
    network.add_component(
        "TechNode",
        "ccgt@region2",
        tech="ccgt",
        node="region2",
        **{"cost_flow_out[costs=monetary]": 3.0},
    )
    network.add_component(
        "TechNode",
        "demand_power@region1",
        tech="demand_power",
        node="region1",
        sink_use_equals=[value * 3 for value in _DEMAND],
    )
    network.validate()
    return network.model


def _read_node_override_directly() -> Any:
    import calliope.model

    definition = {
        "config": {"init": {"name": "node-override"}, "build": {"ensure_feasibility": True}},
        "techs": {
            "ccgt": {
                "base_tech": "supply",
                "carrier_out": "power",
                "flow_cap_max": 100.0,
                "cost_flow_out": {"data": 1.0, "index": "monetary", "dims": "costs"},
            },
            "demand_power": {"base_tech": "demand", "carrier_in": "power"},
            "link": {
                "base_tech": "transmission",
                "carrier_in": "power",
                "carrier_out": "power",
                "link_from": "region1",
                "link_to": "region2",
                "flow_cap_max": 1000.0,
            },
        },
        "nodes": {
            "region1": {"techs": {"ccgt": {"flow_cap_max": 50.0}, "demand_power": None}},
            "region2": {
                "techs": {
                    "ccgt": {"cost_flow_out": {"data": 3.0, "index": "monetary", "dims": "costs"}}
                }
            },
        },
        "data_tables": {
            "demand": {
                "table": "demand",
                "rows": "timesteps",
                "columns": ["nodes", "techs"],
                "add_dims": {"inputs": "sink_use_equals"},
            }
        },
    }
    demand = pd.DataFrame(
        [[value * 3] for value in _DEMAND],
        index=pd.Index(_TIMESTEPS, name="timesteps"),
        columns=pd.MultiIndex.from_tuples([("region1", "demand_power")], names=["nodes", "techs"]),
    )
    return calliope.model.read_dict(definition, data_table_dfs={"demand": demand})


@pytest.mark.parametrize("model", ["custom_default", "shared_label", "node_override"])
def test_the_objective_matches_a_direct_calliope_solve(
    model: str, load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    import calliope.model

    if model == "node_override":
        composed, direct = _build_node_override(), _read_node_override_directly()
    else:
        composed = load_calliope_fixture(model)
        direct = calliope.model.read_netcdf(FIXTURES / f"{model}.nc")

    expected = _solve_directly(direct)

    assert _solve_through_composer(composed, build_solve_request) == pytest.approx(
        expected, rel=1e-6
    )
    assert expected > 0
