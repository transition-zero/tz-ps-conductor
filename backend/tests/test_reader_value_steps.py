from __future__ import annotations

from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any, TypeVar

import numpy as np
import pandas as pd
import pypsa
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.export import build_model_definition
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import NetworkModel

from tests.support.python_steps import count_python_steps
from tz_ps_conductor.network import Network

# The file and the model each read every timestep label in Python, so each test
# compares two networks with the same axis and counts only the steps of the added series.
_TIMESTEP_COUNT = 20_000
# A Python loop over a series takes at least one step for each value it visits.
_MOST_STEPS_FOR_EACH_VALUE = 0.5
_GENERATORS = tuple(f"g{number}" for number in range(10))
_PYPSA_ATTRIBUTES = (
    "p_max_pu",
    "p_min_pu",
    "marginal_cost",
    "efficiency",
    "p_set",
    "q_set",
    "stand_by_cost",
    "start_up_cost",
)
_CALLIOPE_ATTRIBUTES = (
    "source_use_max",
    "source_use_min",
    "source_eff",
    "flow_out_eff",
    "flow_in_eff",
    "cost_flow_out",
    "cost_flow_in",
    "cost_source_use",
)
_TECH_NODES = tuple((f"region{number}", "ccgt") for number in range(4))
_TIMESTEPS = pd.date_range("2005-01-01", periods=_TIMESTEP_COUNT, freq="h")

_Source = TypeVar("_Source")


def _count_added_steps(count: Callable[[_Source], int], one: _Source, many: _Source) -> int:
    # The first count also fills the caches that every later count reads.
    count(one)
    return count(many) - count(one)


def _calculate_step_limit(attributes: tuple[str, ...], series_per_attribute: int) -> float:
    added_values = (len(attributes) - 1) * series_per_attribute * _TIMESTEP_COUNT
    return added_values * _MOST_STEPS_FOR_EACH_VALUE


def _write_pypsa_file(path: Path, attributes: tuple[str, ...]) -> Path:
    network = pypsa.Network()
    network.set_snapshots(list(range(_TIMESTEP_COUNT)))
    numbers = np.random.default_rng(1031).random((_TIMESTEP_COUNT, len(_GENERATORS)))
    series: dict[str, Any] = {
        attribute: pd.DataFrame(numbers, index=network.snapshots, columns=list(_GENERATORS))
        for attribute in attributes
    }
    network.add("Bus", "b")
    network.add("Generator", list(_GENERATORS), bus="b", **series)
    network.export_to_netcdf(path)
    return path


def _count_pypsa_load_steps(path: Path) -> int:
    with count_python_steps() as counted:
        Network.load_network_file("pypsa", path)
    return counted[0]


def test_a_pypsa_file_load_takes_no_step_for_each_series_value(tmp_path: Path) -> None:
    # Arrange
    one = _write_pypsa_file(tmp_path / "one.nc", _PYPSA_ATTRIBUTES[:1])
    many = _write_pypsa_file(tmp_path / "many.nc", _PYPSA_ATTRIBUTES)

    # Act
    added_steps = _count_added_steps(_count_pypsa_load_steps, one, many)

    # Assert
    assert added_steps < _calculate_step_limit(_PYPSA_ATTRIBUTES, len(_GENERATORS))


def _build_read_model(attributes: tuple[str, ...]) -> ReadModel:
    index = pd.MultiIndex.from_tuples(
        [(timestep, node, tech) for timestep in _TIMESTEPS for node, tech in _TECH_NODES],
        names=["timesteps", "nodes", "techs"],
    )
    numbers = np.arange(len(index), dtype=np.float64)
    return ReadModel(
        name="model",
        timesteps=_TIMESTEPS,
        inputs={
            "base_tech": pd.Series({"ccgt": "supply"}, name="base_tech").rename_axis("techs"),
            **{attribute: pd.Series(numbers, index=index) for attribute in attributes},
        },
        active_pairs=_TECH_NODES,
        settings={"mode": "base"},
        math={},
        custom_parameters=frozenset(),
    )


def _count_calliope_import_steps(read: ReadModel) -> int:
    with count_python_steps() as counted:
        CalliopeFramework().import_network(read)
    return counted[0]


def test_a_calliope_import_takes_no_step_for_each_series_value() -> None:
    # Arrange
    one = _build_read_model(_CALLIOPE_ATTRIBUTES[:1])
    many = _build_read_model(_CALLIOPE_ATTRIBUTES)

    # Act
    added_steps = _count_added_steps(_count_calliope_import_steps, one, many)

    # Assert
    assert added_steps < _calculate_step_limit(_CALLIOPE_ATTRIBUTES, len(_TECH_NODES))


def _build_solved_series(attributes: tuple[str, ...]) -> dict[tuple[str, str], pd.DataFrame]:
    names = [f"{tech}@{node}" for node, tech in _TECH_NODES]
    numbers = np.random.default_rng(1031).random((_TIMESTEP_COUNT, len(names)))
    return {
        ("TechNode", attribute): pd.DataFrame(numbers, index=_TIMESTEPS, columns=names)
        for attribute in attributes
    }


def _count_calliope_export_steps(
    model: NetworkModel, series: dict[tuple[str, str], pd.DataFrame]
) -> int:
    with count_python_steps() as counted:
        build_model_definition(model, series)
    return counted[0]


def test_a_calliope_export_takes_no_step_for_each_series_value() -> None:
    # Arrange
    model = CalliopeFramework().import_network(_build_read_model(_CALLIOPE_ATTRIBUTES[:1]))
    one = _build_solved_series(_CALLIOPE_ATTRIBUTES[:1])
    many = _build_solved_series(_CALLIOPE_ATTRIBUTES)

    # Act
    added_steps = _count_added_steps(partial(_count_calliope_export_steps, model), one, many)

    # Assert
    assert added_steps < _calculate_step_limit(_CALLIOPE_ATTRIBUTES, len(_TECH_NODES))
