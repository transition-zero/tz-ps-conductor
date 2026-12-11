"""The measures of a network worked out one timestep window at a time are the measures of
the whole horizon."""

from __future__ import annotations

import importlib.util
import logging
from collections.abc import Callable
from typing import Any, cast

import pandas as pd
import pypsa
import pytest
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import NetworkModel, TimestepWindow
from tz_ps_ports import SolveLimits

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

SUMMED = 1e-9
"""The windows add their totals in another order than PyPSA does."""

_WEIGHTED_STATISTICS = ("supply", "withdrawal", "revenue", "opex")


def _solve(model: NetworkModel) -> pypsa.Network:
    logging.getLogger("linopy").setLevel(logging.WARNING)
    network = build_pypsa_network(model)
    network.optimize(include_objective_constant=False)
    return network


def _read_rows(frame: pd.DataFrame) -> dict[tuple[Any, ...], float]:
    keys = ["name", "component_type", "component_name", "bus", "timestep_index"]
    return {
        _normalise_missing(cast("tuple[Any, ...]", key)): float(value)
        for key, value in frame.set_index(keys)["value"].items()
    }


def _normalise_missing(key: tuple[Any, ...]) -> tuple[Any, ...]:
    return tuple(None if pd.isna(part) else part for part in key)


def _list_one_timestep_windows(timestep_count: int) -> list[TimestepWindow]:
    return [TimestepWindow(start, start + 1) for start in range(timestep_count)]


def _read_whole_and_windowed(
    model: NetworkModel,
    build_measure_frame: Callable[..., pd.DataFrame],
    limits: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> tuple[dict[tuple[Any, ...], float], dict[tuple[Any, ...], float]]:
    """Each from a solve of its own, since the windows leave the network set to the last.
    ``recorded_windows`` then holds the windowed write's windows alone."""
    whole = _read_rows(build_measure_frame(_solve(model)))
    network = _solve(model)
    recorded_windows.clear()
    return whole, _read_rows(build_measure_frame(network, None, limits))


def _read_pypsa_totals(network: pypsa.Network) -> dict[tuple[str, str, str, str], float]:
    """PyPSA's own totals, from a network no window has touched."""
    totals: dict[tuple[str, str, str, str], float] = {}
    for name in _WEIGHTED_STATISTICS:
        found = getattr(network.statistics, name)(
            groupby=["name", "bus"], nice_names=False, drop_zero=False, round=0
        )
        totals.update({(name, *key): float(value) for key, value in found.items()})
    prices = network.statistics.prices(weighting="load", round=0)
    totals.update(
        {("load_weighted_price", "Bus", bus, bus): float(value) for bus, value in prices.items()}
    )
    return totals


@requires_pypsa
def test_every_measure_of_one_timestep_windows_is_the_whole_horizon_s(
    build_weighted_network: Callable[[], NetworkModel],
    build_measure_frame: Callable[..., pd.DataFrame],
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    whole, windowed = _read_whole_and_windowed(
        build_weighted_network(), build_measure_frame, limits_of_one_timestep, recorded_windows
    )

    assert recorded_windows == _list_one_timestep_windows(6)
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)


@requires_pypsa
def test_the_totals_of_one_timestep_windows_carry_every_weighting_as_pypsa_does(
    build_weighted_network: Callable[[], NetworkModel],
    build_measure_frame: Callable[..., pd.DataFrame],
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    """Against PyPSA's own statistics, so a writer that flattened every weighting to 1.0
    would fail here even where its windows agreed with its whole horizon."""
    # Arrange
    expected = _read_pypsa_totals(_solve(build_weighted_network()))

    # Act
    windowed = build_measure_frame(_solve(build_weighted_network()), None, limits_of_one_timestep)

    # Assert
    totals = windowed.loc[windowed["timestep_index"].isna()]
    found = {
        (row.name, row.component_type, row.component_name, row.bus): row.value
        for row in totals.itertuples()
        if (row.name, row.component_type, row.component_name, row.bus) in expected
    }
    assert recorded_windows == _list_one_timestep_windows(6)
    assert found == pytest.approx(expected, rel=SUMMED, abs=1e-6)


@requires_pypsa
def test_a_committable_unit_s_start_up_and_shut_down_opex_add_back_across_windows(
    build_committable_network: Callable[[], NetworkModel],
    build_measure_frame: Callable[..., pd.DataFrame],
    limits_of_one_timestep: SolveLimits,
    recorded_windows: list[TimestepWindow],
) -> None:
    # Act
    whole, windowed = _read_whole_and_windowed(
        build_committable_network(), build_measure_frame, limits_of_one_timestep, recorded_windows
    )

    # Assert
    assert recorded_windows == _list_one_timestep_windows(4)
    assert windowed == pytest.approx(whole, rel=SUMMED, abs=SUMMED)
    assert [
        windowed[(name, "Generator", "unit", "b", None)]
        for name in ("start_up_opex", "shut_down_opex")
    ] == pytest.approx([600.0, 400.0], abs=1e-6)
