"""The ``ValueSource`` over one stored version: its document for the static values and the
filters, and two injected readers for the series and the measures an expression names.

It sits here, below the warehouse, because a warehouse write works a figure out over the
document it is about to store, and a second implementation of this would be a second
answer to the same question.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from copy import copy
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    Quantity,
    Selection,
    ValueLookup,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.network import parse_network_without_series
from tz_ps_models.run_result import OBJECTIVE, OBJECTIVE_CONSTANT
from tz_ps_models.run_values import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    RunValuesQuery,
    RunValueTable,
)
from tz_ps_models.series_table import SeriesIdentity, SeriesSelection

from tz_ps_expressions.measures import Measure

if TYPE_CHECKING:
    import numpy.typing as npt

SeriesReader = Callable[[SeriesSelection], Mapping[SeriesIdentity, "npt.NDArray[np.float64]"]]
RunValuesReader = Callable[[RunValuesQuery], RunValueTable]


class VersionValues:
    """What a calculation reads of one solved version."""

    def __init__(
        self,
        lookup: ValueLookup,
        timestep_count: int,
        read_series: SeriesReader,
        read_run_values: RunValuesReader,
        *,
        is_solved: bool = True,
        metadata: Mapping[str, object] | None = None,
        snapshot_weightings: Mapping[str, Sequence[float]] | None = None,
        energy_weighting_name: str | None = None,
    ) -> None:
        self.is_solved = is_solved
        """Whether the version holds a successful solve's results."""
        self._metadata = metadata or {}
        self._lookup = lookup
        self._timestep_count = timestep_count
        self._snapshot_weightings = snapshot_weightings or {}
        """Every weighting the framework declares, as ``build_snapshot_weightings`` gives
        them."""
        self.energy_weighting_name = energy_weighting_name
        self._read_series = read_series
        self._read_run_values = read_run_values
        self._hides_results = False

    @property
    def lookup(self) -> ValueLookup:
        return self._lookup

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        facts = self._lookup.find_attribute(component_type, attribute)
        if self._hides_results and facts is not None and facts.kind is AttributeKind.RESULT:
            return None
        return facts

    def build_without_results(self) -> VersionValues:
        """These values with every result hidden, so a variable such as a capacity reads its
        input rather than the solved value a version no solve wrote does not hold."""
        hidden = copy(self)
        hidden._hides_results = True
        return hidden

    def has_network(self) -> bool:
        return self._lookup.has_network()

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return self._lookup.list_matches(quantity)

    @property
    def objective(self) -> float | None:
        """The stored objective plus the constant a run that sets
        ``include_objective_constant`` holds apart, so the whole objective either way."""
        objective = as_number(self._metadata.get(OBJECTIVE))
        if objective is None:
            return None
        return objective + (as_number(self._metadata.get(OBJECTIVE_CONSTANT)) or 0.0)

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name is None or name not in self._snapshot_weightings:
            return np.ones(self._timestep_count)
        return np.asarray(self._snapshot_weightings[name], dtype=np.float64)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = self._timestep_count if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        held = {name for name in names if name is not None}
        series = (
            self._read_series(
                SeriesSelection(
                    component_types=frozenset({component_type}),
                    attributes=frozenset({attribute}),
                    component_names=frozenset(held),
                    includes_results=True,
                )
            )
            if is_over_time and held
            else {}
        )
        by_name = {
            (identity.component_type.lower(), identity.component_name, identity.attribute): array
            for identity, array in series.items()
        }
        for row, name in enumerate(names):
            if name is None:
                continue
            found: npt.NDArray[np.float64] | float | None = by_name.get(
                (component_type.lower(), name, attribute)
            )
            if found is None:
                found = as_number(self._lookup.read_value(component_type, name, attribute))
            if found is not None:
                values[row] = found
                is_held[row] = ~np.isnan(values[row])
        return values, is_held

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        held = (self._lookup.read_value(component_type, name, attribute) for name in names)
        return [None if target is None else str(target) for target in held]

    def read_run_values(self, query: RunValuesQuery) -> RunValueTable:
        return self._read_run_values(query)

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        filters: dict[str, frozenset[str]] = {}
        names: list[str] | None = None
        if selection is not None:
            names = self._lookup.list_matches(selection)
            filters = {
                COMPONENT_TYPE_KEY: frozenset({selection.component_type}),
                COMPONENT_KEY: frozenset(names),
            }
        table = self._read_run_values(
            RunValuesQuery(
                names=frozenset({measure.name}),
                filters=filters,
                group_by=(COMPONENT_TYPE_KEY, COMPONENT_KEY),
                is_over_time=measure.is_over_time,
            )
        )
        by_key = {(str(group.group[0]), str(group.group[1])): group for group in table.groups}
        if names is None:
            types = [kind for kind, _ in by_key]
            names = [name for _, name in by_key]
        else:
            assert selection is not None
            types = [selection.component_type] * len(names)
        width = self._timestep_count if measure.is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, key in enumerate(zip(types, names, strict=True)):
            group = by_key.get(key)
            if group is None:
                continue
            values[row] = group.total if group.values is None else group.values
            is_held[row] = True
        return Cells(values, is_held, tuple(names), tuple(types), measure.is_over_time)


def build_version_values(
    document: Mapping[str, Any],
    read_series: SeriesReader,
    read_run_values: RunValuesReader,
    *,
    is_solved: bool = True,
) -> VersionValues | None:
    """``document`` is in the form that ``NetworkModel.serialize_with_series_lengths``
    writes. The lookup reads it without its series, so a network in memory and the same
    network saved give the same cells."""
    model = parse_network_without_series(document)
    framework = get_framework_or_fallback(model.framework_name)
    lookup = framework.find_value_lookup(model)
    if lookup is None:
        return None
    return VersionValues(
        lookup,
        len(model.timesteps),
        read_series,
        read_run_values,
        is_solved=is_solved,
        metadata=model.metadata,
        snapshot_weightings=model.build_snapshot_weightings(),
        energy_weighting_name=framework.energy_weighting_name,
    )


def as_number(value: object) -> float | None:
    """None for a bool, which is an int in Python but never a number a cell holds."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


__all__ = [
    "RunValuesReader",
    "SeriesReader",
    "VersionValues",
    "as_number",
    "build_version_values",
]
