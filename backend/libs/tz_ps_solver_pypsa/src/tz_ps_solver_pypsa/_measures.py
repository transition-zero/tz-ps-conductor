"""The measures PyPSA provides, computed with its own ``statistics`` once the solve ends."""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping
from functools import partial
from typing import Any, NamedTuple, cast, overload

import numpy as np
import pandas as pd
import pypsa
from tz_ps_models import RUN_VALUES_COLUMNS, Measure, RunValueKind, build_coordinates_text
from tz_ps_pypsa.measures import MEASURES
from tz_ps_pypsa.stochastic_scenarios import SCENARIO

from tz_ps_solver_pypsa.errors import UnweightedMeasureError

_COMPONENT = "component"

_NAME = "name"

_BUS = "bus"

_BUS_TYPE = "Bus"

_LOAD_WEIGHTED_PRICE = "load_weighted_price"

_OF_THE_BUS_PRICE = frozenset({_LOAD_WEIGHTED_PRICE, "revenue", "congestion_rent"})
"""PyPSA holds a stochastic scenario's bus price multiplied by the scenario's probability,
and each of these is that price times a number that is not, so a scenario's rows are divided
by its probability. A scenario of no probability has no price to divide, and holds no row."""

_IDENTITY_COLUMNS = ("component_type", "component_name", "bus")

_COORDINATES = "coordinates"

_WEIGHT = "weight"

_GROUPS = [_NAME, _BUS]
"""PyPSA attributes a branch's flow to the bus of each port, so a branch can have a row
per port, which sum to its value with ``groupby=False``."""

_WEIGHTING_BY_MEASURE: dict[str, str | None] = {
    "supply": "generators",
    "withdrawal": "generators",
    "revenue": "objective",
    "congestion_rent": "objective",
    "start_up_opex": None,
    "shut_down_opex": None,
}

_OPEX_PARTS = {"start_up_opex": "start_up_cost", "shut_down_opex": "shut_down_cost"}
"""Measures that are one cost type of ``opex``, read from PyPSA with ``cost_types``."""

_OPEX_COST_TYPES_BY_WEIGHTING: dict[str | None, list[str]] = {
    "objective": [
        "marginal_cost",
        "marginal_cost_quadratic",
        "marginal_cost_storage",
        "spill_cost",
        "stand_by_cost",
    ],
    None: ["start_up_cost", "shut_down_cost"],
}
"""None for a cost charged once for each start or stop, however many hours the snapshot
stands for. PyPSA's per-snapshot ``opex`` adds the cost types up unweighted, so each group
is weighted on its own before they are added."""

_OVER_TIME = {"groupby": _GROUPS, "groupby_time": False, "nice_names": False, "round": 0}
"""``round=0`` here and on the totals, because PyPSA rounds every statistic to five decimal
places by default, and a value rounded before it is weighted does not add up to its total."""

_OF_DECLARED_TYPES = frozenset({"optimal_capacity", "installed_capacity"})
"""PyPSA counts a Store's ``e_nom``, in MWh, in these, where they are in MW."""

_STORAGE_STATISTICS = {
    "optimal_energy_capacity": "optimal_capacity",
    "installed_energy_capacity": "installed_capacity",
}
"""The energy capacity of a Store (``e_nom``) and of a StorageUnit (``p_nom`` times
``max_hours``), which PyPSA gives with ``storage=True``."""

_REVENUE_OF_TYPES = {"congestion_rent": ["Line"]}
"""PyPSA's ``revenue`` of a line is the price at its far bus times what it delivers less the
price at its near bus times what it takes, which is the price difference times its flow."""


def build_measure_values(
    network: pypsa.Network,
    names: Collection[str] | None = None,
    scenarios: Mapping[str, str] | None = None,
) -> pd.DataFrame:
    """One row per measure, component, bus and timestep, and one more per measure,
    component and bus holding its total over the horizon, in ``RUN_VALUES_COLUMNS``.

    A component whose value is zero keeps its rows, so a unit that did not run supplies 0
    rather than nothing. PyPSA gives a zero, not NaN, for a measure that cannot apply,
    such as a load's supply, so those rows are zeros too. A timestep PyPSA leaves empty is
    a zero.

    ``names`` keeps the measures named, and every one PyPSA provides by default.

    ``scenarios`` holds each label's key by the name PyPSA knows its scenario under, for a
    network that holds stochastic scenarios. Each scenario's rows name its label in
    ``coordinates``, and hold its own value, not multiplied by its probability. No row
    holds a value over the scenarios.
    """
    measures = [measure for measure in MEASURES if names is None or measure.name in names]
    name_dtype = pd.CategoricalDtype([measure.name for measure in measures])
    labels = [
        _Label(
            scenario,
            build_coordinates_text({SCENARIO: key}),
            float(network.scenario_weightings[_WEIGHT].astype(np.float64)[scenario]),
        )
        for scenario, key in (scenarios or {}).items()
    ] or [_Label(None, None, None)]
    frames = [
        frame
        for measure in measures
        for frame in _build_measure_frames(network, measure, name_dtype, labels)
    ]
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    for column in (*_IDENTITY_COLUMNS, _COORDINATES):
        shared = pd.CategoricalDtype(
            pd.Index(
                [category for frame in frames for category in frame[column].cat.categories]
            ).unique()
        )
        for frame in frames:
            frame[column] = frame[column].astype(shared)
    return pd.concat(frames, ignore_index=True)[list(RUN_VALUES_COLUMNS)]


def list_measure_names(names: Collection[str] | None = None) -> tuple[str, ...]:
    return tuple(measure.name for measure in MEASURES if names is None or measure.name in names)


class _Label(NamedTuple):
    scenario: str | None
    """The name PyPSA knows the scenario under, and None for a network that holds none."""
    coordinates: str | None
    probability: float | None


@overload
def _find_rows(rows: pd.Series, label: _Label, name: str) -> pd.Series: ...
@overload
def _find_rows(rows: pd.DataFrame, label: _Label, name: str) -> pd.DataFrame: ...
def _find_rows(
    rows: pd.Series | pd.DataFrame, label: _Label, name: str
) -> pd.Series | pd.DataFrame:
    if label.scenario is None:
        return rows
    # A mask, not ``xs``: a scenario with no row of a statistic, as a network with no load
    # has no price, is no fault.
    held = rows.index.get_level_values(SCENARIO) == label.scenario
    found = rows.loc[held].droplevel(SCENARIO)
    if name in _OF_THE_BUS_PRICE:
        assert label.probability is not None
        return found / label.probability
    return found


def _build_measure_frames(
    network: pypsa.Network, measure: Measure, names: pd.CategoricalDtype, labels: list[_Label]
) -> list[pd.DataFrame]:
    if measure.name in _OF_THE_BUS_PRICE:
        labels = [label for label in labels if label.probability != 0]
    if measure.name == _LOAD_WEIGHTED_PRICE:
        prices = _read_load_weighted_prices(network)
        return [
            _build_total_rows(
                measure.name, names, _find_rows(prices, label, measure.name), label.coordinates
            )
            for label in labels
        ]
    if measure.name in _STORAGE_STATISTICS:
        statistic = partial(
            getattr(network.statistics, _STORAGE_STATISTICS[measure.name]), storage=True
        )
    elif measure.name in _OPEX_PARTS:
        statistic = partial(network.statistics.opex, cost_types=[_OPEX_PARTS[measure.name]])
    elif measure.name in _REVENUE_OF_TYPES:
        statistic = partial(network.statistics.revenue, components=_REVENUE_OF_TYPES[measure.name])
    else:
        statistic = getattr(network.statistics, measure.name)
    if measure.name in _OF_DECLARED_TYPES:
        assert measure.component_types is not None
        statistic = partial(statistic, components=sorted(measure.component_types))
    totals = statistic(groupby=_GROUPS, nice_names=False, drop_zero=False, round=0).dropna()
    if measure.name in _OPEX_PARTS:
        totals = totals.reindex(
            _read_costed_components(network, _OPEX_PARTS[measure.name]), fill_value=0.0
        )
    if totals.empty:
        return []
    frames = [
        _build_total_rows(
            measure.name, names, _find_rows(totals, label, measure.name), label.coordinates
        )
        for label in labels
    ]
    if measure.is_over_time:
        over_time = _build_contributions(network, measure.name, statistic)
        kept = (
            pd.DataFrame(over_time)
            .reindex(index=totals.index, columns=network.snapshots)
            .fillna(0.0)
        )
        frames.extend(
            _build_timestep_rows(
                measure.name, names, _find_rows(kept, label, measure.name), label.coordinates
            )
            for label in labels
        )
    return frames


def _read_costed_components(network: pypsa.Network, cost_type: str) -> pd.MultiIndex:
    """PyPSA's ``opex`` has a start-up or shut-down term only for a committable component,
    so every component of a type with the attribute is listed through its marginal cost."""
    types = [
        component.name for component in network.components.values() if cost_type in component.static
    ]
    return cast(
        "pd.MultiIndex",
        network.statistics.opex(
            cost_types=["marginal_cost"],
            components=types,
            groupby=_GROUPS,
            nice_names=False,
            drop_zero=False,
            round=0,
        ).index,
    )


def _read_load_weighted_prices(network: pypsa.Network) -> pd.Series:
    """``prices`` groups by bus only, so each bus gets the index of the other totals."""
    has_scenarios = network.has_scenarios
    if has_scenarios:
        prices = _calculate_scenario_prices(network)
    else:
        prices = network.statistics.prices(weighting="load", round=0).dropna()
    buses = (prices.index.get_level_values(_NAME) if has_scenarios else prices.index).astype(str)
    arrays = [[_BUS_TYPE] * len(buses), buses, buses]
    levels = [_COMPONENT, _NAME, _BUS]
    if has_scenarios:
        arrays.insert(0, prices.index.get_level_values(SCENARIO))
        levels.insert(0, SCENARIO)
    index = pd.MultiIndex.from_arrays(arrays, names=levels)
    return pd.Series(prices.to_numpy(dtype=np.float64), index=index)


def _calculate_scenario_prices(network: pypsa.Network) -> Any:
    """PyPSA's own calculation, with the withdrawal kept apart for each scenario. PyPSA
    1.4.0 adds the withdrawal of every scenario together by bus, finds no column of a
    scenario's bus under that name, and so weights each of its prices by 1."""
    prices = network.c.buses.dynamic.marginal_price
    withdrawn = network.statistics.withdrawal(groupby=_BUS, nice_names=False, groupby_time=False)
    weights = withdrawn.groupby([SCENARIO, _BUS]).sum().T
    weights = weights.reindex(prices.columns, axis=1, fill_value=1)
    steps = network.snapshot_weightings.objective
    return ((steps @ (weights * prices)) / (steps @ weights)).dropna()


def _build_contributions(
    network: pypsa.Network, name: str, statistic: Callable[..., pd.DataFrame]
) -> pd.DataFrame:
    if name != "opex":
        if name not in _WEIGHTING_BY_MEASURE:
            raise UnweightedMeasureError(name)
        return _build_weighted(network, statistic(**_OVER_TIME), _WEIGHTING_BY_MEASURE[name])
    parts = [
        _build_weighted(network, part, weighting)
        for weighting, cost_types in _OPEX_COST_TYPES_BY_WEIGHTING.items()
        if not (part := statistic(cost_types=cost_types, **_OVER_TIME)).empty
    ]
    if not parts:
        return pd.DataFrame(
            index=pd.MultiIndex.from_tuples([], names=[_COMPONENT, *_GROUPS]),
            columns=network.snapshots,
            dtype=np.float64,
        )
    combined = pd.concat(parts)
    return combined.groupby(level=list(range(combined.index.nlevels))).sum()


def _build_weighted(
    network: pypsa.Network, over_time: pd.DataFrame, weighting: str | None
) -> pd.DataFrame:
    if weighting is None:
        return over_time
    return over_time.mul(network.snapshot_weightings[weighting], axis=1)


def _build_total_rows(
    name: str, names: pd.CategoricalDtype, totals: pd.Series, coordinates: str | None
) -> pd.DataFrame:
    count = len(totals)
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": pd.Categorical([name] * count, dtype=names),
            **_build_identity(cast("pd.MultiIndex", totals.index), 1),
            "timestep_index": pd.array([pd.NA] * count, dtype="Int32"),
            "value": totals.to_numpy(dtype=np.float64),
            _COORDINATES: _build_coordinates(coordinates, count),
        }
    )


def _build_timestep_rows(
    name: str, names: pd.CategoricalDtype, over_time: pd.DataFrame, coordinates: str | None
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
            _COORDINATES: _build_coordinates(coordinates, count),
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


def _build_coordinates(coordinates: str | None, count: int) -> pd.Categorical[str]:
    if coordinates is None:
        return pd.Categorical.from_codes(
            np.full(count, -1, dtype=np.int8), categories=pd.Index([], dtype=str)
        )
    return _build_repeated(coordinates, count)


def _build_repeated(value: str, count: int) -> pd.Categorical[str]:
    return pd.Categorical.from_codes(np.zeros(count, dtype=np.int8), categories=pd.Index([value]))
