"""The measures Calliope provides, worked out from the outputs a solve places on its
components, which are Calliope's own variables and global expressions."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass
from typing import Final

import numpy as np
import pandas as pd
from numpy.typing import NDArray
from tz_ps_calliope import FRAMEWORK_NAME
from tz_ps_calliope.attribute_names import AttributeNameError, parse_attribute_name
from tz_ps_calliope.component_types import GLOBAL, TECH, TECH_NODE
from tz_ps_calliope.constraints import is_transmission, read_carriers
from tz_ps_calliope.registry import load_registry
from tz_ps_expressions import Measure, list_framework_measures
from tz_ps_models import RUN_VALUES_COLUMNS, NetworkModel, RunValueKind

FloatArray = NDArray[np.float64]
Holder = tuple[str, str]
"""A component a measure is stored on, as its type and name."""

_CARRIERS: Final = "carriers"
_COSTS: Final = "costs"
_NODES: Final = "nodes"
_WEIGHTS: Final = "timestep_weights"
_COST_WEIGHTS: Final = "objective_cost_weights"
_OUTPUT_FLAGS: Final = ("carrier_out",)


@dataclass(frozen=True)
class SolvedOutputs:
    """What a solve placed, read the same way from the solve and from a stored version."""

    model: NetworkModel
    """The network the solve read, for its techs' carriers and its weights."""
    constants: Mapping[Holder, Mapping[str, float]]
    """Each component's constant outputs, by attribute."""
    series: Mapping[tuple[str, str], pd.DataFrame]
    """Each series, inputs and outputs, by component type and attribute: a column per
    component and a row per timestep."""
    timestep_count: int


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


def build_measure_values(
    outputs: SolvedOutputs, names: Collection[str] | None = None
) -> pd.DataFrame:
    """One row per measure, component and timestep, and one more per measure and component
    holding its total over the horizon, in ``RUN_VALUES_COLUMNS``. A per-timestep value is
    for one timestep; the total weights each by ``timestep_weights``, as Calliope's costs do.

    A component that holds none of what a measure is built from has no rows for it.
    ``names`` keeps the measures named, and every one Calliope provides by default."""
    reader = _OutputReader(outputs)
    frames = [
        _build_rows(measure, values, reader.weights)
        for measure in list_framework_measures(FRAMEWORK_NAME)
        if names is None or measure.name in names
        for values in [_CALCULATIONS[measure.name](reader)]
        if values
    ]
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    return pd.concat(frames, ignore_index=True)[list(RUN_VALUES_COLUMNS)]


def list_measure_names(names: Collection[str] | None = None) -> tuple[str, ...]:
    return tuple(
        measure.name
        for measure in list_framework_measures(FRAMEWORK_NAME)
        if names is None or measure.name in names
    )


class _OutputReader:
    def __init__(self, outputs: SolvedOutputs) -> None:
        self._outputs = outputs
        self._components = {
            (component.component_type, component.name): component
            for component in outputs.model.components
        }
        self.weights = self._read_timestep_weights()
        self._cost_weights = self._read_cost_weights()

    def iterate_holders(self) -> Iterator[Holder]:
        for component_type, name in self._components:
            if component_type == TECH_NODE or (
                component_type == TECH and is_transmission(self._components[(component_type, name)])
            ):
                yield component_type, name

    def calculate_series_sum(
        self, family: str, scale: Callable[[Mapping[str, str]], float] | None = None
    ) -> dict[Holder, FloatArray]:
        """Each holder's series of ``family``, every label of its name added together."""
        summed: dict[Holder, FloatArray] = {}
        for (component_type, attribute), frame in self._outputs.series.items():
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
            for attribute, value in self._outputs.constants.get(holder, {}).items():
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

    def _read_timestep_weights(self) -> FloatArray:
        count = self._outputs.timestep_count
        frame = self._outputs.series.get((GLOBAL, _WEIGHTS))
        if frame is not None and len(frame.columns):
            return frame.iloc[:, 0].to_numpy(dtype=np.float64)
        held = None
        for (component_type, _), component in self._components.items():
            if component_type == GLOBAL:
                held = component.find_value(_WEIGHTS)
        weight = float(held) if isinstance(held, float) else 1.0
        return np.full(count, weight)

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


_Values = dict[Holder, FloatArray]


def _calculate_supply(reader: _OutputReader) -> _Values:
    return reader.calculate_series_sum("flow_out")


def _calculate_withdrawal(reader: _OutputReader) -> _Values:
    return reader.calculate_series_sum("flow_in")


def _calculate_opex(reader: _OutputReader) -> _Values:
    """Calliope's operating cost of a timestep already holds its weight, which is taken out
    so that the total weights each timestep once."""
    summed = reader.calculate_series_sum("cost_operation_variable", reader.read_cost_weight)
    weights = reader.weights
    return {
        holder: np.divide(values, weights, out=np.zeros_like(values), where=weights != 0)
        for holder, values in summed.items()
    }


def _calculate_capex(reader: _OutputReader) -> _Values:
    totals: dict[Holder, float] = {}
    for family in ("cost_investment_annualised", "cost_operation_fixed"):
        for holder, held in reader.read_constants(family).items():
            totals[holder] = totals.get(holder, 0.0) + sum(
                reader.read_cost_weight(labels) * value for labels, value in held
            )
    return {holder: np.array([total]) for holder, total in totals.items()}


def _calculate_optimal_capacity(reader: _OutputReader) -> _Values:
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
    return {holder: np.array([capacity]) for holder, capacity in capacities.items()}


_CALCULATIONS: Final[Mapping[str, Callable[[_OutputReader], _Values]]] = {
    "optimal_capacity": _calculate_optimal_capacity,
    "supply": _calculate_supply,
    "withdrawal": _calculate_withdrawal,
    "capex": _calculate_capex,
    "opex": _calculate_opex,
}


def _build_rows(measure: Measure, values: _Values, weights: FloatArray) -> pd.DataFrame:
    """Built from numpy arrays, so no solved number becomes a Python float."""
    holders = sorted(values)
    grid = np.vstack([values[holder] for holder in holders])
    totals = grid @ weights if measure.is_over_time else grid[:, 0]
    frames = [
        _build_frame(measure.name, holders, pd.array([pd.NA] * len(holders), dtype="Int32"), totals)
    ]
    if measure.is_over_time:
        count = grid.shape[1]
        indexes = pd.array(np.tile(np.arange(count, dtype=np.int32), len(holders)), dtype="Int32")
        frames.append(_build_frame(measure.name, holders, indexes, grid.ravel(), count))
    return pd.concat(frames, ignore_index=True)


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
            "component_type": np.repeat([holder[0] for holder in holders], repeats),
            "component_name": np.repeat([holder[1] for holder in holders], repeats),
            "bus": pd.Categorical.from_codes(
                np.full(count, -1, dtype=np.int8), categories=pd.Index([], dtype=str)
            ),
            "timestep_index": timesteps,
            "value": np.asarray(values, dtype=np.float64),
        }
    )


def _build_repeated(value: str, count: int) -> pd.Categorical[str]:
    return pd.Categorical.from_codes(np.zeros(count, dtype=np.int8), categories=pd.Index([value]))
