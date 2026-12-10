"""The measures of a network worked out one timestep window at a time are the measures of
the whole horizon."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pandas as pd
import pypsa
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import NetworkModel
from tz_ps_ports import SolveLimits
from tz_ps_pypsa import FRAMEWORK_NAME

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

SUMMED = 1e-9
"""The windows add their totals in another order than PyPSA does."""

_QUERY_LIMIT_BYTES = 256 * 1024**2

_TIMESTEPS = ["t0", "t1", "t2", "t3", "t4", "t5"]


def _build_limits_of_one_timestep(tmp_path: Path) -> SolveLimits:
    """Too little room for even one timestep's rows, so each window holds one timestep."""
    return SolveLimits(_QUERY_LIMIT_BYTES, tmp_path / "spill", _QUERY_LIMIT_BYTES + 1)


def _build_weighted_network() -> NetworkModel:
    """Weighted 3.0 at most snapshots and unlike the default 1.0 at the rest, with a line
    that congests, so each price, each rent and each weighting differs between windows."""
    return NetworkModel.model_validate(
        {
            "name": "windowed",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": _TIMESTEPS,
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


def _solve(model: NetworkModel) -> pypsa.Network:
    logging.getLogger("linopy").setLevel(logging.WARNING)
    network = build_pypsa_network(model)
    network.optimize(include_objective_constant=False)
    return network


def _read_rows(frame: pd.DataFrame) -> dict[tuple[Any, ...], float]:
    keys = ["name", "component_type", "component_name", "bus", "timestep_index"]
    return {
        _replace_missing(cast("tuple[Any, ...]", key)): float(value)
        for key, value in frame.set_index(keys)["value"].items()
    }


def _replace_missing(key: tuple[Any, ...]) -> tuple[Any, ...]:
    return tuple(None if pd.isna(part) else part for part in key)


def _read_whole_and_windowed(
    network: pypsa.Network, build_measure_frame: Callable[..., pd.DataFrame], tmp_path: Path
) -> tuple[dict[tuple[Any, ...], float], dict[tuple[Any, ...], float]]:
    """The whole horizon first, since the windows leave the network set to the last."""
    whole = _read_rows(build_measure_frame(network))
    windowed = _read_rows(
        build_measure_frame(network, None, _build_limits_of_one_timestep(tmp_path))
    )
    return whole, windowed


@pytest.fixture(scope="module")
def weighted() -> pypsa.Network:
    return _solve(_build_weighted_network())


@requires_pypsa
def test_every_measure_of_one_timestep_windows_is_the_whole_horizon_s(
    weighted: pypsa.Network, build_measure_frame: Callable[..., pd.DataFrame], tmp_path: Path
) -> None:
    whole, windowed = _read_whole_and_windowed(weighted, build_measure_frame, tmp_path)

    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)


@requires_pypsa
def test_the_windows_cover_a_price_a_rent_and_every_weighting(
    build_measure_frame: Callable[..., pd.DataFrame], tmp_path: Path
) -> None:
    """Without this, the equality above could hold over measures that are all zero."""
    windowed = build_measure_frame(
        _solve(_build_weighted_network()), None, _build_limits_of_one_timestep(tmp_path)
    )

    totals = windowed.loc[windowed["timestep_index"].isna()].groupby("name")["value"].sum()

    covered = totals.reindex(["load_weighted_price", "congestion_rent", "supply", "opex"])
    assert (covered.fillna(0.0) != 0).all()


@requires_pypsa
def test_a_committable_unit_s_start_up_and_shut_down_opex_add_back_across_windows(
    build_measure_frame: Callable[..., pd.DataFrame], tmp_path: Path
) -> None:
    # Arrange
    network = _solve(_build_committable_network())

    # Act
    whole, windowed = _read_whole_and_windowed(network, build_measure_frame, tmp_path)

    # Assert
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)
    assert [
        windowed[(name, "Generator", "unit", "b", None)]
        for name in ("start_up_opex", "shut_down_opex")
    ] == pytest.approx([600.0, 400.0], abs=1e-6)
