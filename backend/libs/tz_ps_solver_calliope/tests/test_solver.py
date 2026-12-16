from __future__ import annotations

import importlib.metadata
import importlib.util
import json
import math
import sys
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd
import pytest
import xarray as xr
from tz_ps_calliope import FRAMEWORK_NAME
from tz_ps_models import OBJECTIVE, SOLVE_TIME, FailureReason, Framework, NetworkModel
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, SolveError, SolverDependencies
from tz_ps_solver_calliope.placement import place_outputs
from tz_ps_solver_calliope.solver import CalliopeSolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

requires_calliope = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

_TIMESTEPS = [f"2005-01-01 {hour:02d}:00:00" for hour in range(4)]

# national_scale solved directly with Calliope 0.7.0's HiGHS backend.
_NATIONAL_SCALE_OBJECTIVE = 329520.2670791964


def _solver() -> CalliopeSolver:
    return CalliopeSolver(SolverDependencies(object_store=InMemoryObjectStore()))


def _assert_nothing_written(handover: NetworkHandover) -> None:
    with pytest.raises(ObjectNotFoundError):
        handover.open_topology_for_read()


def _two_region(*components: dict[str, Any]) -> NetworkModel:
    """Two nodes, a supply tech at region1 and a link to region2, plus ``components``."""
    return NetworkModel.model_validate(
        {
            "name": "two-region",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": _TIMESTEPS,
            "components": [
                {"component_type": "Global", "name": "global"},
                {"component_type": "Node", "name": "region1"},
                {"component_type": "Node", "name": "region2"},
                {"component_type": "Tech", "name": "ccgt", "base_tech": "supply"},
                {
                    "component_type": "Tech",
                    "name": "ac",
                    "base_tech": "transmission",
                    "link_from": "region1",
                    "link_to": "region2",
                },
                {
                    "component_type": "TechNode",
                    "name": "ccgt@region1",
                    "tech": "ccgt",
                    "node": "region1",
                },
                *components,
            ],
        }
    )


def _topology_of(handover: NetworkHandover) -> dict[str, Any]:
    with handover.open_topology_for_read() as stream:
        loaded: dict[str, Any] = json.loads(stream.read().decode("utf-8"))
    return loaded


def _series_of(handover: NetworkHandover, component_type: str, attribute: str) -> pd.DataFrame:
    with open_connection(handover, None) as connection:
        found: pd.DataFrame = connection.execute(
            "SELECT component_name, timestep_index, value FROM read_parquet('handover://series') "
            "WHERE component_type = ? AND attribute = ?",
            [component_type, attribute],
        ).df()
    return found.pivot(index="timestep_index", columns="component_name", values="value")


def test_a_missing_calliope_reports_the_solver_not_provisioned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(sys.modules, "calliope", None)
    for name in [name for name in sys.modules if name.startswith("tz_ps_solver_calliope")]:
        monkeypatch.delitem(sys.modules, name)
    (entry_point,) = importlib.metadata.entry_points(group="tz_ps_runner.solvers", name="calliope")

    solver = entry_point.load()(SolverDependencies(object_store=InMemoryObjectStore()))

    assert solver.framework == FRAMEWORK_NAME
    assert solver.is_provisioned() is False


@requires_calliope
def test_a_handover_breaking_a_rule_fails_before_the_model_is_built(
    monkeypatch: pytest.MonkeyPatch, build_solve_request: Any
) -> None:
    import calliope.model

    def _never(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("calliope.read_dict was called")

    monkeypatch.setattr(calliope.model, "read_dict", _never)
    breaking = _two_region(
        {"component_type": "TechNode", "name": "ac@region1", "tech": "ac", "node": "region1"}
    )
    request = build_solve_request(breaking)

    with pytest.raises(SolveError) as raised:
        _solver().solve(request)

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "ac@region1" in str(raised.value)
    _assert_nothing_written(request.output_handover)


def test_a_non_finite_network_level_output_is_a_float_stored_as_its_string() -> None:
    results = xr.Dataset(
        {
            "total_levelised_cost": xr.DataArray(
                [[0.25], [np.nan]],
                coords={"carriers": ["power", "heat"], "costs": ["monetary"]},
                dims=("carriers", "costs"),
            ),
            "spores_baseline_cost_tracked": xr.DataArray(np.inf),
        }
    )

    placed = place_outputs(results, _two_region())

    heat = "total_levelised_cost[carriers=heat,costs=monetary]"
    assert math.isnan(placed.metadata[heat])  # type: ignore[arg-type]
    assert placed.metadata["spores_baseline_cost_tracked"] == math.inf
    solved = _two_region().model_dump(mode="json") | {"metadata": placed.metadata}
    assert NetworkModel.model_validate(solved).model_dump(mode="json")["metadata"] == {
        "total_levelised_cost[carriers=power,costs=monetary]": 0.25,
        heat: "NaN",
        "spores_baseline_cost_tracked": "Infinity",
    }


def test_outputs_are_placed_by_their_dimensions() -> None:
    model = _two_region(
        {"component_type": "Tech", "name": "demand_power", "base_tech": "demand"},
        {
            "component_type": "TechNode",
            "name": "demand_power@region2",
            "tech": "demand_power",
            "node": "region2",
        },
    )
    techs = ["ccgt", "ac", "demand_power"]
    capacity = np.array([[[10.0], [5.0], [np.nan]], [[np.nan], [5.0], [3.0]]])
    results = xr.Dataset(
        {
            "flow_cap": xr.DataArray(
                capacity,
                coords={"nodes": ["region1", "region2"], "techs": techs, "carriers": ["power"]},
                dims=("nodes", "techs", "carriers"),
            ),
            "unmet_demand": xr.DataArray(
                np.zeros((2, 1, 4)),
                coords={"nodes": ["region1", "region2"], "carriers": ["power"]},
                dims=("nodes", "carriers", "timesteps"),
            ),
            "systemwide_capacity_factor": xr.DataArray(
                [[0.5], [0.25], [np.nan]],
                coords={"techs": techs, "carriers": ["power"]},
                dims=("techs", "carriers"),
            ),
            "not_an_output": xr.DataArray(1.0),
        }
    )

    placed = place_outputs(results, model)

    constants = {
        (solved.component_type, solved.component_name, solved.parameter.attribute): list(
            solved.parameter.values
        )
        for solved in placed.parameters
    }
    assert constants == {
        ("TechNode", "ccgt@region1", "flow_cap[carriers=power]"): [10.0],
        ("TechNode", "demand_power@region2", "flow_cap[carriers=power]"): [3.0],
        ("Tech", "ac", "flow_cap[carriers=power,nodes=region1]"): [5.0],
        ("Tech", "ac", "flow_cap[carriers=power,nodes=region2]"): [5.0],
        ("Tech", "ccgt", "systemwide_capacity_factor[carriers=power]"): [0.5],
        ("Tech", "ac", "systemwide_capacity_factor[carriers=power]"): [0.25],
    }
    frames = {(frame.component_type, frame.attribute): frame.frame for frame in placed.frames}
    assert list(frames) == [("Node", "unmet_demand[carriers=power]")]
    assert list(frames[("Node", "unmet_demand[carriers=power]")].columns) == [
        "region1",
        "region2",
    ]
    assert placed.metadata == {}


def test_a_series_output_drops_a_component_it_holds_no_value_for() -> None:
    flows = np.full((2, 2, 1, 4), np.nan)
    flows[0, 0, 0, :] = [1.0, 2.0, 3.0, 4.0]
    flows[1, 1, 0, :] = [0.5, 0.5, 0.5, 0.5]
    results = xr.Dataset(
        {
            "flow_out": xr.DataArray(
                flows,
                coords={
                    "nodes": ["region1", "region2"],
                    "techs": ["ccgt", "ac"],
                    "carriers": ["power"],
                },
                dims=("nodes", "techs", "carriers", "timesteps"),
            )
        }
    )

    placed = place_outputs(results, _two_region())

    frames = {(frame.component_type, frame.attribute): frame.frame for frame in placed.frames}
    assert sorted(frames) == [
        ("Tech", "flow_out[carriers=power,nodes=region2]"),
        ("TechNode", "flow_out[carriers=power]"),
    ]
    assert frames[("TechNode", "flow_out[carriers=power]")]["ccgt@region1"].tolist() == [
        1.0,
        2.0,
        3.0,
        4.0,
    ]
    assert list(frames[("Tech", "flow_out[carriers=power,nodes=region2]")].columns) == ["ac"]


@requires_calliope
def test_national_scale_solves_to_the_direct_calliope_objective(
    load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    request = build_solve_request(load_calliope_fixture("national_scale"))

    written = _solver().solve(request)

    metadata = _topology_of(written)["metadata"]
    assert metadata[OBJECTIVE] == pytest.approx(_NATIONAL_SCALE_OBJECTIVE, rel=1e-6)
    assert float(metadata[SOLVE_TIME]) > 0.0
    flows = _series_of(written, "TechNode", "flow_out[carriers=power]")
    assert "ccgt@region1" in flows.columns
    assert len(flows) == 120


@requires_calliope
def test_an_infeasible_model_fails_the_run_as_infeasible(
    load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    model = load_calliope_fixture("transmission_only_outputs")
    for component in model.components:
        if component.component_type == "Global":
            component.ensure_feasibility = False
        if component.name == "ccgt":
            component.flow_cap_max = 1.0
    request = build_solve_request(model)

    with pytest.raises(SolveError) as raised:
        _solver().solve(request)

    assert raised.value.reason is FailureReason.INFEASIBLE
    assert "infeasible" in str(raised.value)
    _assert_nothing_written(request.output_handover)


@requires_calliope
def test_an_unknown_run_parameter_fails_before_the_handover_is_read(
    build_solve_request: Any,
) -> None:
    request = build_solve_request(_two_region(), {"solver_option": {}})

    with pytest.raises(SolveError, match="solver_option"):
        _solver().solve(request)


@requires_calliope
def test_a_value_calliope_refuses_fails_the_run_as_a_solver_error(
    load_calliope_fixture: Any, build_solve_request: Any
) -> None:
    request = build_solve_request(
        load_calliope_fixture("national_scale"), {"zero_threshold": "nope"}
    )

    with pytest.raises(SolveError) as raised:
        _solver().solve(request)

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "nope" in str(raised.value)


@requires_calliope
@pytest.mark.parametrize("target", ["calliope.model.read_dict", "calliope.model.Model.build"])
def test_running_out_of_memory_in_calliope_is_not_a_solver_error(
    monkeypatch: pytest.MonkeyPatch,
    load_calliope_fixture: Any,
    build_solve_request: Any,
    target: str,
) -> None:
    def _exhaust(*args: Any, **kwargs: Any) -> None:
        raise MemoryError

    monkeypatch.setattr(target, _exhaust)
    request = build_solve_request(load_calliope_fixture("national_scale"))

    with pytest.raises(MemoryError):
        _solver().solve(request)


def _installed_distributions(**versions: str) -> Callable[[str], str]:
    def version(name: str) -> str:
        if name not in versions:
            raise importlib.metadata.PackageNotFoundError(name)
        return versions[name]

    return version


def _find_backend_label(solver: CalliopeSolver) -> str | None:
    declared = Framework.get(FRAMEWORK_NAME).solve_options
    [choice] = solver.build_solve_options(declared).get_option("backend").allowed_values or ()
    return choice.label


def test_the_backend_is_named_tz_highs_when_that_build_is_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )

    # Act
    label = _find_backend_label(_solver())

    # Assert
    assert label == "TZ-HiGHS"


def test_the_backend_description_names_the_installed_highs_build(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        _installed_distributions(**{"tz-highspy": "1.0.0+highs1.16.0"}),
    )
    declared = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    offered = _solver().build_solve_options(declared)

    # Assert
    assert "Only TZ-HiGHS is accepted." in (offered.get_option("backend").description or "")


def test_the_backend_is_named_highs_without_the_tz_build(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setattr(importlib.metadata, "version", _installed_distributions())

    # Act
    label = _find_backend_label(_solver())

    # Assert
    assert label == "HiGHS"
