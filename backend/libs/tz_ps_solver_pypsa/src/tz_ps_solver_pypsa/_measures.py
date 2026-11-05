"""The measures PyPSA provides, computed with its own ``statistics`` once the solve ends."""

from __future__ import annotations

from functools import partial

import numpy as np
import pandas as pd
import pypsa
from tz_ps_expressions import Measure, list_framework_measures
from tz_ps_models import RUN_VALUES_COLUMNS, RunValueKind
from tz_ps_pypsa import FRAMEWORK_NAME

_COMPONENT = "component"

_NAME = "name"

_BUS = "bus"

_GROUPS = [_NAME, _BUS]
"""PyPSA attributes a branch's flow to the bus of each port, so a branch can have a row
per port, which sum to its value with ``groupby=False``."""

_LEFT_OUT = {"optimal_capacity": frozenset({"Store"}), "installed_capacity": frozenset({"Store"})}
"""A Store's capacity is its ``e_nom``, in MWh, where these measures are in MW."""


def build_measure_values(network: pypsa.Network) -> pd.DataFrame:
    """One row per measure, component, bus and timestep, and one more per measure,
    component and bus holding its total over the horizon, in ``RUN_VALUES_COLUMNS``.

    A component whose value is zero keeps its rows, so a unit that did not run supplies 0
    rather than nothing. PyPSA gives a zero, not NaN, for a measure that cannot apply,
    such as a load's supply, so those rows are zeros too. A timestep PyPSA leaves empty is
    a zero.
    """
    frames = [
        frame
        for measure in list_framework_measures(FRAMEWORK_NAME)
        for frame in _build_measure_frames(network, measure)
    ]
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    return pd.concat(frames, ignore_index=True)[list(RUN_VALUES_COLUMNS)]


def _build_measure_frames(network: pypsa.Network, measure: Measure) -> list[pd.DataFrame]:
    statistic = getattr(network.statistics, measure.name)
    if measure.name in _LEFT_OUT:
        components = network.branch_components | network.one_port_components
        statistic = partial(statistic, components=sorted(components - _LEFT_OUT[measure.name]))
    totals = statistic(groupby=_GROUPS, nice_names=False, drop_zero=False).dropna()
    frames = [_build_total_rows(measure.name, totals)]
    if measure.is_over_time:
        over_time = statistic(groupby=_GROUPS, aggregate_time=False, nice_names=False)
        kept = over_time.loc[over_time.index.isin(totals.index)].fillna(0.0)
        frames.append(_build_timestep_rows(measure.name, kept))
    return frames


def _build_total_rows(name: str, totals: pd.Series) -> pd.DataFrame:
    count = len(totals)
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": _build_repeated(name, count),
            "component_type": totals.index.get_level_values(_COMPONENT).astype(str),
            "component_name": totals.index.get_level_values(_NAME).astype(str),
            "bus": totals.index.get_level_values(_BUS).astype(str),
            "timestep_index": pd.array([pd.NA] * count, dtype="Int32"),
            "value": totals.to_numpy(dtype=np.float64),
        }
    )


def _build_timestep_rows(name: str, over_time: pd.DataFrame) -> pd.DataFrame:
    """Built from the frame's buffer, so no solved number becomes a Python float."""
    components, timesteps = over_time.shape
    count = components * timesteps
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": _build_repeated(name, count),
            "component_type": np.repeat(
                over_time.index.get_level_values(_COMPONENT).astype(str).to_numpy(), timesteps
            ),
            "component_name": np.repeat(
                over_time.index.get_level_values(_NAME).astype(str).to_numpy(), timesteps
            ),
            "bus": np.repeat(
                over_time.index.get_level_values(_BUS).astype(str).to_numpy(), timesteps
            ),
            "timestep_index": pd.array(
                np.tile(np.arange(timesteps, dtype=np.int32), components), dtype="Int32"
            ),
            "value": over_time.to_numpy(dtype=np.float64).ravel(),
        }
    )


def _build_repeated(value: str, count: int) -> pd.Categorical[str]:
    return pd.Categorical.from_codes(np.zeros(count, dtype=np.int8), categories=pd.Index([value]))
