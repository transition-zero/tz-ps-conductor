"""The measures PyPSA provides, computed with its own ``statistics`` once the solve ends."""

from __future__ import annotations

from collections.abc import Collection
from functools import partial
from typing import cast

import numpy as np
import pandas as pd
import pypsa
from tz_ps_expressions import Measure, list_framework_measures
from tz_ps_models import RUN_VALUES_COLUMNS, RunValueKind
from tz_ps_pypsa import FRAMEWORK_NAME

_COMPONENT = "component"

_NAME = "name"

_BUS = "bus"

_IDENTITY_COLUMNS = ("component_type", "component_name", "bus")

_GROUPS = [_NAME, _BUS]
"""PyPSA attributes a branch's flow to the bus of each port, so a branch can have a row
per port, which sum to its value with ``groupby=False``."""

_LEFT_OUT = {"optimal_capacity": frozenset({"Store"}), "installed_capacity": frozenset({"Store"})}
"""A Store's capacity is its ``e_nom``, in MWh, where these measures are in MW."""

_STORAGE_STATISTICS = {
    "optimal_energy_capacity": "optimal_capacity",
    "installed_energy_capacity": "installed_capacity",
}
"""The energy capacity of a Store (``e_nom``) and of a StorageUnit (``p_nom`` times
``max_hours``), which PyPSA gives with ``storage=True``."""


def build_measure_values(
    network: pypsa.Network, names: Collection[str] | None = None
) -> pd.DataFrame:
    """One row per measure, component, bus and timestep, and one more per measure,
    component and bus holding its total over the horizon, in ``RUN_VALUES_COLUMNS``.

    A component whose value is zero keeps its rows, so a unit that did not run supplies 0
    rather than nothing. PyPSA gives a zero, not NaN, for a measure that cannot apply,
    such as a load's supply, so those rows are zeros too. A timestep PyPSA leaves empty is
    a zero.

    ``names`` keeps the measures named, and every one PyPSA provides by default.
    """
    measures = [
        measure
        for measure in list_framework_measures(FRAMEWORK_NAME)
        if names is None or measure.name in names
    ]
    name_dtype = pd.CategoricalDtype([measure.name for measure in measures])
    frames = [
        frame
        for measure in measures
        for frame in _build_measure_frames(network, measure, name_dtype)
    ]
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    for column in _IDENTITY_COLUMNS:
        shared = pd.CategoricalDtype(
            pd.Index(
                [category for frame in frames for category in frame[column].cat.categories]
            ).unique()
        )
        for frame in frames:
            frame[column] = frame[column].astype(shared)
    return pd.concat(frames, ignore_index=True)[list(RUN_VALUES_COLUMNS)]


def list_measure_names(names: Collection[str] | None = None) -> tuple[str, ...]:
    return tuple(
        measure.name
        for measure in list_framework_measures(FRAMEWORK_NAME)
        if names is None or measure.name in names
    )


def _build_measure_frames(
    network: pypsa.Network, measure: Measure, names: pd.CategoricalDtype
) -> list[pd.DataFrame]:
    if measure.name in _STORAGE_STATISTICS:
        statistic = partial(
            getattr(network.statistics, _STORAGE_STATISTICS[measure.name]), storage=True
        )
    else:
        statistic = getattr(network.statistics, measure.name)
    if measure.name in _LEFT_OUT:
        components = network.branch_components | network.one_port_components
        statistic = partial(statistic, components=sorted(components - _LEFT_OUT[measure.name]))
    totals = statistic(groupby=_GROUPS, nice_names=False, drop_zero=False).dropna()
    if totals.empty:
        return []
    frames = [_build_total_rows(measure.name, names, totals)]
    if measure.is_over_time:
        over_time = statistic(groupby=_GROUPS, aggregate_time=False, nice_names=False)
        kept = over_time.loc[over_time.index.isin(totals.index)].fillna(0.0)
        frames.append(_build_timestep_rows(measure.name, names, kept))
    return frames


def _build_total_rows(name: str, names: pd.CategoricalDtype, totals: pd.Series) -> pd.DataFrame:
    count = len(totals)
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": pd.Categorical([name] * count, dtype=names),
            **_build_identity(cast("pd.MultiIndex", totals.index), 1),
            "timestep_index": pd.array([pd.NA] * count, dtype="Int32"),
            "value": totals.to_numpy(dtype=np.float64),
        }
    )


def _build_timestep_rows(
    name: str, names: pd.CategoricalDtype, over_time: pd.DataFrame
) -> pd.DataFrame:
    """Built from the frame's buffer, so no solved number becomes a Python float."""
    components, timesteps = over_time.shape
    count = components * timesteps
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": pd.Categorical.from_codes(
                np.full(count, names.categories.get_loc(name), dtype=np.int8), dtype=names
            ),
            **_build_identity(cast("pd.MultiIndex", over_time.index), timesteps),
            "timestep_index": pd.array(
                np.tile(np.arange(timesteps, dtype=np.int32), components), dtype="Int32"
            ),
            "value": over_time.to_numpy(dtype=np.float64).ravel(),
        }
    )


def _build_identity(index: pd.MultiIndex, repeats: int) -> dict[str, pd.Categorical[str]]:
    """Each column from the index's own codes, so no name becomes a string per row."""
    return {
        column: pd.Categorical.from_codes(
            np.repeat(index.codes[index.names.index(level)], repeats),
            categories=index.levels[index.names.index(level)].astype(str),
        )
        for column, level in zip(_IDENTITY_COLUMNS, (_COMPONENT, _NAME, _BUS), strict=True)
    }


def _build_repeated(value: str, count: int) -> pd.Categorical[str]:
    return pd.Categorical.from_codes(np.zeros(count, dtype=np.int8), categories=pd.Index([value]))
