"""The measures PyPSA provides, computed with its own ``statistics`` once the solve ends."""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Iterable, Iterator, Sequence
from dataclasses import replace
from functools import partial
from typing import Any, Final, cast

import numpy as np
import pandas as pd
import pypsa
from tz_ps_models import Measure, RunValueKind, TimestepWindow
from tz_ps_ports import SolveLimits, SolveRequest
from tz_ps_pypsa.measures import MEASURES
from tz_ps_solver_support import (
    HeldSeries,
    RunValueParts,
    SolvedNetwork,
    TimestepFootprint,
    WideFrame,
    WindowSeries,
    build_measure_windows,
    open_connection,
    open_run_value_parts,
    write_output_handover_through,
)

from tz_ps_solver_pypsa.errors import UnweightedMeasureError

_COMPONENT = "component"

_NAME = "name"

_BUS = "bus"

_PORT = "port"

_COST_TYPE = "cost_type"

_BUS_TYPE = "Bus"

_LOAD_WEIGHTED_PRICE = "load_weighted_price"

_IDENTITY_COLUMNS = ("component_type", "component_name", "bus")

_BUS_COLUMN = re.compile(r"bus\d*")

_PORT_FLOW = re.compile(r"p\d+")

_COSTS = frozenset(
    f"{cost}{suffix}"
    for cost in (
        "marginal_cost",
        "marginal_cost_quadratic",
        "marginal_cost_storage",
        "spill_cost",
        "start_up_cost",
        "shut_down_cost",
        "stand_by_cost",
    )
    for suffix in ("", "_piecewise_opt")
)

_COMMITMENT = frozenset({"status", "start_up", "shut_down"})

_BRANCH_TYPES = frozenset({"Line", "Transformer", "Link", "Process"})

MEASURED_ATTRIBUTES_BY_TYPE: Final = {
    "Bus": frozenset({"marginal_price"}),
    "Generator": frozenset({"p", *_COMMITMENT, *_COSTS}),
    "Load": frozenset({"p"}),
    "ShuntImpedance": frozenset({"p"}),
    "StorageUnit": frozenset({"p", "p_dispatch", "spill", "state_of_charge", *_COSTS}),
    "Store": frozenset({"p", "e", *_COSTS}),
    "Link": frozenset({*_COMMITMENT, *_COSTS}),
    "Process": frozenset({*_COMMITMENT, *_COSTS}),
}
"""The series a measure reads, beside the flow at each port of a branch.
``test_measured_series.py`` records what PyPSA's statistics read, and fails on a series this
misses, because a series left unread changes a number and raises nothing."""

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

_COST_TYPES_BY_OPEX_MEASURE = {
    "opex": [
        cost_type
        for cost_types in _OPEX_COST_TYPES_BY_WEIGHTING.values()
        for cost_type in cost_types
    ],
    **{name: [cost_type] for name, cost_type in _OPEX_PARTS.items()},
}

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


def is_measured_series(component_type: str, attribute: str) -> bool:
    if component_type in _BRANCH_TYPES and _PORT_FLOW.fullmatch(attribute):
        return True
    return attribute in MEASURED_ATTRIBUTES_BY_TYPE.get(component_type, frozenset())


def build_held_series(network: pypsa.Network) -> HeldSeries:
    return HeldSeries(
        tuple(
            WideFrame(component.name, attribute, frame)
            for component in network.components.values()
            for attribute, frame in component.dynamic.items()
            if is_measured_series(component.name, attribute) and not frame.empty
        )
    )


class MeasuredNetwork:
    """A network whose measures are worked out one timestep window at a time. Each window
    replaces the network's snapshots, and its measured series, with the window's own."""

    def __init__(
        self, network: pypsa.Network, series: WindowSeries, limits: SolveLimits | None
    ) -> None:
        self.network = network
        self._series = series
        self._limits = limits
        self._snapshots = network.snapshots
        # Warning: set_snapshots fills 1.0 for a weighting it does not hold, so each
        # window takes its weightings from the whole horizon's.
        self._weightings = network.snapshot_weightings.copy()
        self._held: list[tuple[str, str]] = []

    def build_windows(self, measures: Sequence[Measure]) -> list[TimestepWindow]:
        footprint = TimestepFootprint(
            _calculate_rows_per_timestep(self.network, measures), self._series.column_count
        )
        return build_measure_windows(self._limits, len(self._snapshots), footprint)

    def iterate_window_frames(self, window: TimestepWindow) -> Iterator[WideFrame]:
        return self._series.iterate_frames(window)

    def set_window(self, window: TimestepWindow, frames: Iterable[WideFrame]) -> None:
        snapshots = self._snapshots[window.start : window.stop]
        if not self.network.snapshots.equals(snapshots):
            self._clear_held_series()
            self.network.set_snapshots(cast("Sequence[object]", snapshots))
            self.network.snapshot_weightings = self._weightings.loc[snapshots]
        for wide in frames:
            self.network.components[wide.component_type].dynamic[wide.attribute] = wide.frame
            self._held.append((wide.component_type, wide.attribute))

    def _clear_held_series(self) -> None:
        """So that a new window's snapshots do not reindex the frames of the last."""
        for component_type, attribute in self._held:
            dynamic = self.network.components[component_type].dynamic
            dynamic[attribute] = pd.DataFrame(index=self.network.snapshots)
        self._held.clear()


def write_measure_values(
    measured: MeasuredNetwork, parts: RunValueParts, names: Collection[str] | None = None
) -> None:
    """One row per measure, component, bus and timestep, and one more per measure,
    component and bus holding its total over the horizon, in ``RUN_VALUES_COLUMNS``.

    A component whose value is zero keeps its rows, so a unit that did not run supplies 0
    rather than nothing. PyPSA gives a zero, not NaN, for a measure that cannot apply,
    such as a load's supply, so those rows are zeros too. A timestep PyPSA leaves empty is
    a zero.

    ``names`` keeps the measures named, and every one PyPSA provides by default. The
    network is left set to the last window.
    """
    measures = _list_measures(names)
    sums = _MeasureSums(parts, measures)
    for position, window in enumerate(measured.build_windows(measures)):
        measured.set_window(window, measured.iterate_window_frames(window))
        if position == 0:
            _write_static_rows(measured.network, measures, parts)
        for measure in measures:
            _write_window_values(measured.network, measure, window, sums)
    sums.write_total_rows(measured.network)


def write_solved_with_measures(
    request: SolveRequest,
    solved: SolvedNetwork,
    network: pypsa.Network,
    constraint_values: pd.DataFrame | None,
    limits: SolveLimits | None,
) -> None:
    """Sizes each window from the solve limit less the query limit, which leaves out what
    the solve process already holds, and leaves ``network`` set to the last window."""
    handover = request.output_handover
    with (
        open_connection(handover, limits) as connection,
        open_run_value_parts(connection, limits) as parts,
    ):
        measured = MeasuredNetwork(network, build_held_series(network), limits)
        write_measure_values(measured, parts)
        if constraint_values is not None:
            parts.write_part(constraint_values)
        solved = replace(solved, run_values=parts, measures=list_measure_names())
        write_output_handover_through(connection, handover, solved)


def list_measure_names(names: Collection[str] | None = None) -> tuple[str, ...]:
    return tuple(measure.name for measure in _list_measures(names))


def _list_measures(names: Collection[str] | None) -> list[Measure]:
    return [measure for measure in MEASURES if names is None or measure.name in names]


def _calculate_rows_per_timestep(network: pypsa.Network, measures: Sequence[Measure]) -> int:
    """At least the timestep rows the largest measure over time adds for each timestep: one
    for each port of each type it may hold."""
    ports = _calculate_ports_by_type(network)
    return max(
        (
            sum(
                count
                for component_type, count in ports.items()
                if measure.component_types is None or component_type in measure.component_types
            )
            for measure in measures
            if measure.is_over_time
        ),
        default=0,
    )


def _calculate_ports_by_type(network: pypsa.Network) -> dict[str, int]:
    counts: dict[str, int] = {}
    for component in network.components.values():
        buses = [column for column in component.static.columns if _BUS_COLUMN.fullmatch(column)]
        if buses:
            counts[component.name] = len(component.static) * len(buses)
    return counts


class _MeasureSums:
    """Each window's timestep rows go to the parts at once. The totals of each term, and the
    two halves of each load-weighted price, are summed until the last window."""

    def __init__(self, parts: RunValueParts, measures: Sequence[Measure]) -> None:
        self._parts = parts
        self._term_totals = {
            measure.name: _build_empty_totals() for measure in measures if measure.is_over_time
        }
        self._price_halves = (_build_empty_totals(), _build_empty_totals())

    def write_timestep_rows(self, name: str, over_time: pd.DataFrame, start: int) -> None:
        self._parts.write_part(_build_timestep_rows(name, over_time, start))

    def update_term_totals(self, name: str, term_totals: pd.Series) -> None:
        self._term_totals[name] = _calculate_sum_keeping_missing(
            self._term_totals[name], term_totals
        )

    def update_price_halves(self, numerators: pd.Series, denominators: pd.Series) -> None:
        """The numerators add up across windows and so do the denominators, where the
        prices they make do not."""
        held_numerators, held_denominators = self._price_halves
        self._price_halves = (
            _calculate_sum_keeping_missing(held_numerators, numerators),
            _calculate_sum_keeping_missing(held_denominators, denominators),
        )

    def write_total_rows(self, network: pypsa.Network) -> None:
        for name, term_totals in self._term_totals.items():
            totals = _calculate_bus_totals(network, name, term_totals)
            if not totals.empty:
                self._parts.write_part(_build_total_rows(name, totals))
        if not self._price_halves[0].empty:
            prices = _calculate_load_weighted_prices(*self._price_halves)
            if not prices.empty:
                self._parts.write_part(_build_total_rows(_LOAD_WEIGHTED_PRICE, prices))


def _build_empty_totals() -> pd.Series:
    return pd.Series(dtype=np.float64)


def _calculate_sum_keeping_missing(held: pd.Series, added: pd.Series) -> pd.Series:
    """A term absent from one window adds nothing there, and a NaN stays NaN, as it does in
    PyPSA's weighted sum over the whole horizon."""
    if added.empty:
        return held
    if held.empty:
        return added
    index = held.index.union(added.index)
    return held.reindex(index, fill_value=0.0) + added.reindex(index, fill_value=0.0)


def _write_static_rows(
    network: pypsa.Network, measures: Sequence[Measure], parts: RunValueParts
) -> None:
    for measure in measures:
        if not measure.is_over_time and measure.name != _LOAD_WEIGHTED_PRICE:
            statistic = _build_statistic(network, measure)
            totals: pd.Series = statistic(
                groupby=_GROUPS, nice_names=False, drop_zero=False, round=0
            ).dropna()
            if not totals.empty:
                parts.write_part(_build_total_rows(measure.name, totals))


def _write_window_values(
    network: pypsa.Network, measure: Measure, window: TimestepWindow, sums: _MeasureSums
) -> None:
    if measure.name == _LOAD_WEIGHTED_PRICE:
        sums.update_price_halves(*_calculate_price_halves(network))
        return
    if not measure.is_over_time:
        return
    statistic = _build_statistic(network, measure)
    term_totals = _calculate_term_totals(measure.name, statistic)
    totals = _calculate_bus_totals(network, measure.name, term_totals)
    if totals.empty:
        return
    sums.update_term_totals(measure.name, term_totals)
    over_time = _build_contributions(network, measure.name, statistic)
    kept = pd.DataFrame(over_time).reindex(index=totals.index, columns=network.snapshots)
    sums.write_timestep_rows(measure.name, kept.fillna(0.0), window.start)


def _build_statistic(network: pypsa.Network, measure: Measure) -> Callable[..., Any]:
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
    return statistic


def _calculate_term_totals(name: str, statistic: Callable[..., Any]) -> pd.Series:
    """One total for each term PyPSA weights over time: each port, and for an opex measure
    each cost type at each port. A term's total is NaN when one of its values is missing, and
    PyPSA's sum of the terms then reads that NaN as zero, so the windows keep the NaN until
    ``_calculate_bus_totals`` makes the same sum."""
    cost_types = _COST_TYPES_BY_OPEX_MEASURE.get(name)
    if cost_types is None:
        return _calculate_port_totals(statistic)
    by_cost_type = {
        cost_type: totals
        for cost_type in cost_types
        if not (
            totals := _calculate_cost_type_totals(partial(statistic, cost_types=[cost_type]))
        ).empty
    }
    if not by_cost_type:
        return _build_empty_totals()
    term_totals: pd.Series = pd.concat(by_cost_type, names=[_COST_TYPE])
    ports = cast("pd.MultiIndex", term_totals.index).droplevel([_COST_TYPE])
    return term_totals.loc[pd.Index(ports.isin(_list_opex_ports(statistic)))]


def _list_opex_ports(statistic: Callable[..., Any]) -> pd.MultiIndex:
    """Warning: PyPSA's ``opex`` gives no total for any port of a type when one series of one
    cost type is absent, so a term of another cost type must not keep that port."""
    return cast(
        "pd.MultiIndex",
        _calculate_port_totals(partial(statistic, groupby_time=_has_missing_value)).index,
    )


def _calculate_cost_type_totals(statistic: Callable[..., Any]) -> pd.Series:
    """PyPSA's ``opex`` sums a port's terms before it groups the ports, which reads a term
    with a missing value as zero, so this reads that term as NaN in place of its sum."""
    totals = _calculate_port_totals(statistic)
    holes = _calculate_port_totals(partial(statistic, groupby_time=_has_missing_value))
    return totals.mask(holes.reindex(totals.index, fill_value=0) > 0)


def _has_missing_value(values: pd.Series) -> bool:
    return bool(values.isna().any())


def _calculate_port_totals(statistic: Callable[..., Any]) -> pd.Series:
    totals: pd.Series = statistic(
        groupby=_build_port_grouping,
        groupby_method="first",
        nice_names=False,
        drop_zero=False,
        round=0,
    )
    return totals


def _build_port_grouping(
    network: pypsa.Network, component_type: str, port: str = "", nice_names: bool = False
) -> list[pd.Series]:
    """PyPSA calls this for each port. Each group holds one port, and ``first`` keeps its
    total, NaN included."""
    static = network.components[component_type].static
    names = static.index
    return [
        pd.Series(names, index=names, name=_NAME),
        static[f"bus{port}"].rename(_BUS),
        pd.Series(port, index=names, name=_PORT),
    ]


def _calculate_bus_totals(network: pypsa.Network, name: str, term_totals: pd.Series) -> pd.Series:
    """PyPSA gives a statistic with nothing to measure no bus level."""
    totals = (
        term_totals
        if term_totals.empty
        else term_totals.groupby(level=[_COMPONENT, _NAME, _BUS]).sum().dropna()
    )
    if name in _OPEX_PARTS:
        return totals.reindex(_build_costed_components(network, _OPEX_PARTS[name]), fill_value=0.0)
    return totals


def _build_costed_components(network: pypsa.Network, cost_type: str) -> pd.MultiIndex:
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


def _calculate_price_halves(network: pypsa.Network) -> tuple[pd.Series, pd.Series]:
    """The sums above and below PyPSA's ``prices(weighting="load")``, as it works them out."""
    prices = network.components["Bus"].dynamic["marginal_price"]
    weights = (
        network.statistics.withdrawal(groupby="bus", nice_names=False, groupby_time=False)
        .groupby("bus")
        .sum()
        .T.reindex(prices.columns, axis=1, fill_value=1)
    )
    objective = network.snapshot_weightings["objective"]
    return objective @ (weights * prices), objective @ weights


def _calculate_load_weighted_prices(numerators: pd.Series, denominators: pd.Series) -> pd.Series:
    """PyPSA drops a price of zero by default, and the bus then has no row; ``prices`` groups
    by bus only, so each bus gets the index of the other totals."""
    prices = numerators / denominators
    prices = prices[prices != 0].dropna()
    buses = prices.index.astype(str)
    index = pd.MultiIndex.from_arrays(
        [[_BUS_TYPE] * len(buses), buses, buses], names=[_COMPONENT, _NAME, _BUS]
    )
    return pd.Series(prices.to_numpy(dtype=np.float64), index=index)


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


def _build_total_rows(name: str, totals: pd.Series) -> pd.DataFrame:
    count = len(totals)
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": _build_repeated(name, count),
            **_build_identity(cast("pd.MultiIndex", totals.index), 1),
            "timestep_index": pd.array([pd.NA] * count, dtype="Int32"),
            "value": totals.to_numpy(dtype=np.float64),
        }
    )


def _build_timestep_rows(name: str, over_time: pd.DataFrame, start: int) -> pd.DataFrame:
    """Built from the frame's buffer, so no solved number becomes a Python float. ``start``
    is the window's first timestep in the whole horizon."""
    components, timesteps = over_time.shape
    count = components * timesteps
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": _build_repeated(name, count),
            **_build_identity(cast("pd.MultiIndex", over_time.index), timesteps),
            "timestep_index": pd.array(
                np.tile(np.arange(start, start + timesteps, dtype=np.int32), components),
                dtype="Int32",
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
