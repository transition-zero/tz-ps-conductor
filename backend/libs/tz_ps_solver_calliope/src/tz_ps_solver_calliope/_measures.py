"""The measures Calliope provides, worked out from the outputs a solve places on its
components, which are Calliope's own variables and global expressions."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Final

import numpy as np
import pandas as pd
from numpy.typing import NDArray
from tz_ps_calliope.attribute_names import AttributeNameError, parse_attribute_name
from tz_ps_calliope.component_types import GLOBAL, TECH, TECH_NODE
from tz_ps_calliope.constraints import is_transmission, read_carriers
from tz_ps_calliope.measures import MEASURES
from tz_ps_calliope.registry import load_registry
from tz_ps_models import Measure, NetworkModel, RunValueKind, TimestepWindow
from tz_ps_ports import SolveLimits
from tz_ps_solver_support import (
    RunValueParts,
    TimestepFootprint,
    WindowSeries,
    build_measure_windows,
)

FloatArray = NDArray[np.float64]
Holder = tuple[str, str]
"""A component a measure is stored on, as its type and name."""

_Values = dict[Holder, FloatArray]

_CARRIERS: Final = "carriers"
_COSTS: Final = "costs"
_NODES: Final = "nodes"
_COST_WEIGHTS: Final = "objective_cost_weights"
_OUTPUT_FLAGS: Final = ("carrier_out",)

_FAMILY_BY_MEASURE: Final = {
    "supply": "flow_out",
    "withdrawal": "flow_in",
    "opex": "cost_operation_variable",
}
"""The family of the series each measure over time adds up."""

_COST_WEIGHTED: Final = frozenset({"opex"})


@dataclass(frozen=True)
class MeasuredOutputs:
    """What a solve placed, read the same way from the solve and from a stored version, one
    timestep window of its series at a time."""

    model: NetworkModel
    """The network the solve read, for its techs' carriers, its cost weights and its
    timesteps."""
    constants: Mapping[Holder, Mapping[str, float]]
    """Each component's constant outputs, by attribute."""
    series: WindowSeries
    """The series of each family a measure adds up: a column per component and a row per
    timestep."""
    limits: SolveLimits | None


def is_measured_series(component_type: str, attribute: str) -> bool:
    if component_type not in (TECH_NODE, TECH):
        return False
    return any(
        _find_labels(attribute, family) is not None for family in _FAMILY_BY_MEASURE.values()
    )


def read_constants(model: NetworkModel) -> dict[Holder, dict[str, float]]:
    """Each constant a stored version's components hold."""
    constants: dict[Holder, dict[str, float]] = {}
    for component in model.components:
        held = {
            parameter.attribute: value
            for parameter in component.parameters
            if isinstance(value := component.find_value(parameter.attribute), float)
        }
        if held:
            constants[(component.component_type, component.name)] = held
    return constants


def write_measure_values(
    outputs: MeasuredOutputs, parts: RunValueParts, names: Collection[str] | None = None
) -> None:
    """One row per measure, component and timestep, and one more per measure and component
    holding its total over the horizon, in ``RUN_VALUES_COLUMNS``. Calliope weighs every
    timestep 1, so the total adds the timesteps.

    A component that holds none of what a measure is built from has no rows for it.
    ``names`` keeps the measures named, and every one Calliope provides by default."""
    measures = [measure for measure in MEASURES if names is None or measure.name in names]
    reader = _OutputReader(outputs.model, outputs.constants)
    for measure in measures:
        if measure.name in _STATIC_CALCULATIONS:
            _write_total_rows(parts, measure.name, _STATIC_CALCULATIONS[measure.name](reader))
    over_time = [measure for measure in measures if measure.name in _FAMILY_BY_MEASURE]
    totals: dict[str, dict[Holder, float]] = {measure.name: {} for measure in over_time}
    for window in _build_windows(outputs, reader, over_time):
        series = {
            (wide.component_type, wide.attribute): wide.frame
            for wide in outputs.series.iterate_frames(window)
        }
        for measure in over_time:
            values = _calculate_series_sum(reader, series, measure.name)
            parts.write_part(_build_timestep_rows(measure.name, values, window.start))
            totals[measure.name] = _calculate_summed_totals(totals[measure.name], values)
    for name, held in totals.items():
        _write_total_rows(parts, name, held)


def list_measure_names(names: Collection[str] | None = None) -> tuple[str, ...]:
    return tuple(measure.name for measure in MEASURES if names is None or measure.name in names)


def _build_windows(
    outputs: MeasuredOutputs, reader: _OutputReader, over_time: Sequence[Measure]
) -> list[TimestepWindow]:
    rows_per_timestep = len(list(reader.iterate_holders())) if over_time else 0
    footprint = TimestepFootprint(rows_per_timestep, outputs.series.column_count)
    return build_measure_windows(outputs.limits, len(outputs.model.timesteps), footprint)


def _calculate_series_sum(
    reader: _OutputReader, series: Mapping[tuple[str, str], pd.DataFrame], name: str
) -> _Values:
    scale = reader.read_cost_weight if name in _COST_WEIGHTED else None
    return reader.calculate_series_sum(series, _FAMILY_BY_MEASURE[name], scale)


def _calculate_summed_totals(
    totals: Mapping[Holder, float], values: _Values
) -> dict[Holder, float]:
    return {
        **totals,
        **{
            holder: totals.get(holder, 0.0) + float(window_values.sum())
            for holder, window_values in values.items()
        },
    }


def _write_total_rows(parts: RunValueParts, name: str, totals: Mapping[Holder, float]) -> None:
    if totals:
        holders = sorted(totals)
        values = np.array([totals[holder] for holder in holders], dtype=np.float64)
        indexes = pd.array([pd.NA] * len(holders), dtype="Int32")
        parts.write_part(_build_frame(name, holders, indexes, values))


class _OutputReader:
    def __init__(
        self, model: NetworkModel, constants: Mapping[Holder, Mapping[str, float]]
    ) -> None:
        self._constants = constants
        self._components = {
            (component.component_type, component.name): component for component in model.components
        }
        self._cost_weights = self._read_cost_weights()

    def iterate_holders(self) -> Iterator[Holder]:
        for component_type, name in self._components:
            if component_type == TECH_NODE or (
                component_type == TECH and is_transmission(self._components[(component_type, name)])
            ):
                yield component_type, name

    def calculate_series_sum(
        self,
        series: Mapping[tuple[str, str], pd.DataFrame],
        family: str,
        scale: Callable[[Mapping[str, str]], float] | None = None,
    ) -> dict[Holder, FloatArray]:
        """Each holder's series of ``family``, every label of its name added together."""
        summed: dict[Holder, FloatArray] = {}
        for (component_type, attribute), frame in series.items():
            labels = _find_labels(attribute, family)
            if labels is None or component_type not in (TECH_NODE, TECH):
                continue
            factor = 1.0 if scale is None else scale(labels)
            for name in frame.columns:
                holder = (component_type, str(name))
                values = np.nan_to_num(frame[name].to_numpy(dtype=np.float64)) * factor
                summed[holder] = summed[holder] + values if holder in summed else values
        return summed

    def read_constants(self, family: str) -> dict[Holder, list[tuple[Mapping[str, str], float]]]:
        found: defaultdict[Holder, list[tuple[Mapping[str, str], float]]] = defaultdict(list)
        for holder in self.iterate_holders():
            for attribute, value in self._constants.get(holder, {}).items():
                labels = _find_labels(attribute, family)
                if labels is not None and not np.isnan(value):
                    found[holder].append((labels, value))
        return found

    def read_output_carriers(self, holder: Holder) -> set[str]:
        component = self._components[holder]
        if holder[0] == TECH:
            return read_carriers(component, _OUTPUT_FLAGS)
        tech = self._components.get((TECH, str(component.metadata.get("tech"))))
        return set() if tech is None else read_carriers(tech, _OUTPUT_FLAGS)

    def read_cost_weight(self, labels: Mapping[str, str]) -> float:
        return self._cost_weights.get(labels.get(_COSTS, ""), self._cost_weights.get("", 1.0))

    def _read_cost_weights(self) -> dict[str, float]:
        """By cost class, under ``""`` the weight of every class not named."""
        default = load_registry().entries[_COST_WEIGHTS].default
        weights = {"": float(default) if isinstance(default, (int, float)) else 1.0}
        for (component_type, _), component in self._components.items():
            if component_type != GLOBAL:
                continue
            for attribute, value in component.metadata.items():
                labels = _find_labels(attribute, _COST_WEIGHTS)
                if labels is not None and isinstance(value, (int, float)):
                    weights[labels.get(_COSTS, "")] = float(value)
        return weights


def _find_labels(attribute: str, family: str) -> dict[str, str] | None:
    try:
        parsed = parse_attribute_name(attribute)
    except AttributeNameError:
        return None
    return dict(parsed.dimensions) if parsed.family == family else None


def _calculate_capex(reader: _OutputReader) -> dict[Holder, float]:
    totals: dict[Holder, float] = {}
    for family in ("cost_investment_annualised", "cost_operation_fixed"):
        for holder, held in reader.read_constants(family).items():
            totals[holder] = totals.get(holder, 0.0) + sum(
                reader.read_cost_weight(labels) * value for labels, value in held
            )
    return totals


def _calculate_optimal_capacity(reader: _OutputReader) -> dict[Holder, float]:
    """The flow capacity of each carrier the tech puts out. A transmission tech holds one at
    each end, and the larger is its capacity."""
    capacities: dict[Holder, float] = {}
    for holder, held in reader.read_constants("flow_cap").items():
        carriers = reader.read_output_carriers(holder)
        by_node: defaultdict[str, float] = defaultdict(float)
        for labels, value in held:
            if labels.get(_CARRIERS) in carriers:
                by_node[labels.get(_NODES, "")] += value
        if by_node:
            capacities[holder] = max(by_node.values())
    return capacities


_STATIC_CALCULATIONS: Final[Mapping[str, Callable[[_OutputReader], dict[Holder, float]]]] = {
    "optimal_capacity": _calculate_optimal_capacity,
    "capex": _calculate_capex,
}


def _build_timestep_rows(name: str, values: _Values, start: int) -> pd.DataFrame:
    """Built from numpy arrays, so no solved number becomes a Python float. ``start`` is the
    window's first timestep in the whole horizon."""
    if not values:
        return pd.DataFrame()
    holders = sorted(values)
    grid = np.vstack([values[holder] for holder in holders])
    count = grid.shape[1]
    indexes = pd.array(
        np.tile(np.arange(start, start + count, dtype=np.int32), len(holders)), dtype="Int32"
    )
    return _build_frame(name, holders, indexes, grid.ravel(), count)


def _build_frame(
    name: str,
    holders: list[Holder],
    timesteps: pd.api.extensions.ExtensionArray,
    values: FloatArray,
    repeats: int = 1,
) -> pd.DataFrame:
    count = len(values)
    return pd.DataFrame(
        {
            "kind": _build_repeated(RunValueKind.MEASURE.value, count),
            "name": _build_repeated(name, count),
            "component_type": _build_categorical([holder[0] for holder in holders], repeats),
            "component_name": _build_categorical([holder[1] for holder in holders], repeats),
            "bus": pd.Categorical.from_codes(
                np.full(count, -1, dtype=np.int8), categories=pd.Index([], dtype=str)
            ),
            "timestep_index": timesteps,
            "value": np.asarray(values, dtype=np.float64),
        }
    )


def _build_categorical(values: list[str], repeats: int) -> pd.Categorical[str]:
    """Each name once, and a code for each row, so a long name costs no more for each row
    than a short one, as ``RUN_VALUE_ROW_BYTES`` assumes."""
    categories, codes = np.unique(np.asarray(values, dtype=object), return_inverse=True)
    return pd.Categorical.from_codes(
        np.repeat(codes.astype(np.int32), repeats), categories=pd.Index(categories, dtype=str)
    )


def _build_repeated(value: str, count: int) -> pd.Categorical[str]:
    return pd.Categorical.from_codes(np.zeros(count, dtype=np.int8), categories=pd.Index([value]))
