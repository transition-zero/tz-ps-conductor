"""Calliope's results, placed on the components that hold them by their dimensions.

A result over ``nodes`` goes on the Node, over ``techs`` on the Tech, and over both on
the TechNode, or on a transmission Tech with ``nodes=`` in its name, since a
transmission tech has no TechNode. A result over neither is network metadata. Every other dimension goes into the attribute's name.
"""

from __future__ import annotations

import itertools
from collections import defaultdict
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

import numpy as np
import pandas as pd
from numpy.typing import NDArray
from tz_ps_calliope.attribute_names import build_attribute_name
from tz_ps_calliope.component_types import NODE, TECH, TECH_NODE
from tz_ps_calliope.registry import EntryKind, load_registry
from tz_ps_models import NetworkModel, Parameter
from tz_ps_models.parameter import ValueKind
from tz_ps_models.values import MetadataValue, normalise_extended_float
from tz_ps_solver_support import SolvedFrame, SolvedParameter

if TYPE_CHECKING:
    import xarray as xr

_OUTPUT_KINDS: Final = frozenset(
    {EntryKind.VARIABLE, EntryKind.GLOBAL_EXPRESSION, EntryKind.POSTPROCESSED}
)
_NODES: Final = "nodes"
_TECHS: Final = "techs"
_TIMESTEPS: Final = "timesteps"
_TRANSMISSION: Final = "transmission"

_Labels = Mapping[str, str]


@dataclass(frozen=True)
class PlacedOutputs:
    metadata: dict[str, MetadataValue] = field(default_factory=dict)
    parameters: list[SolvedParameter] = field(default_factory=list)
    frames: list[SolvedFrame] = field(default_factory=list)


@dataclass(frozen=True)
class _Target:
    component_type: str
    name: str
    labels: _Labels


@dataclass(frozen=True)
class _Held:
    """The components a result may land on: a solve adds none."""

    nodes: frozenset[str]
    techs: frozenset[str]
    tech_nodes: frozenset[str]
    transmission: frozenset[str]

    def find_target(self, labels: _Labels) -> _Target | None:
        node, tech = labels.get(_NODES), labels.get(_TECHS)
        if tech is None:
            return _Target(NODE, node, {}) if node in self.nodes else None
        if node is None:
            return _Target(TECH, tech, {}) if tech in self.techs else None
        if tech in self.transmission:
            return _Target(TECH, tech, {_NODES: node})
        name = f"{tech}@{node}"
        return _Target(TECH_NODE, name, {}) if name in self.tech_nodes else None


def place_outputs(results: xr.Dataset, model: NetworkModel) -> PlacedOutputs:
    """Only a result the registry declares as an output is placed, and only on a
    component the model holds. A value Calliope leaves NaN is dropped, except in the
    metadata, which keeps it as its sentinel."""
    entries = load_registry().entries
    held = _find_held(model)
    placed = PlacedOutputs()
    for name in sorted(str(variable) for variable in results.data_vars):
        entry = entries.get(name)
        if entry is not None and entry.kind in _OUTPUT_KINDS:
            _place_result(name, results[name], held, list(model.timesteps), placed)
    return placed


def _find_held(model: NetworkModel) -> _Held:
    names: defaultdict[str, set[str]] = defaultdict(set)
    transmission: set[str] = set()
    for component in model.components:
        names[component.component_type].add(component.name)
        if component.component_type == TECH and (
            component.metadata.get("base_tech") == _TRANSMISSION
        ):
            transmission.add(component.name)
    return _Held(
        frozenset(names[NODE]),
        frozenset(names[TECH]),
        frozenset(names[TECH_NODE]),
        frozenset(transmission),
    )


def _place_result(
    family: str,
    result: xr.DataArray,
    held: _Held,
    timesteps: Sequence[str],
    placed: PlacedOutputs,
) -> None:
    on_components = [dimension for dimension in (_NODES, _TECHS) if dimension in result.dims]
    timed = _TIMESTEPS in result.dims
    in_name = [
        str(dimension) for dimension in result.dims if dimension not in (_NODES, _TECHS, _TIMESTEPS)
    ]
    ordered = result.transpose(*in_name, *on_components, *([_TIMESTEPS] if timed else []))
    if not on_components:
        if not timed:
            _place_metadata(family, ordered, in_name, placed)
        return
    columns: defaultdict[tuple[str, str], dict[str, NDArray[np.float64]]] = defaultdict(dict)
    for labels, values in _iterate_cells(ordered, [*in_name, *on_components]):
        target = held.find_target(labels)
        if target is None:
            continue
        name_labels = {dimension: labels[dimension] for dimension in in_name} | dict(target.labels)
        attribute = build_attribute_name(family, name_labels)
        if timed:
            columns[(target.component_type, attribute)][target.name] = values
        elif not np.isnan(values):
            placed.parameters.append(_build_constant(target, attribute, values))
    placed.frames.extend(_build_frames(columns, timesteps))


def _place_metadata(
    family: str, ordered: xr.DataArray, in_name: list[str], placed: PlacedOutputs
) -> None:
    for labels, value in _iterate_cells(ordered, in_name):
        placed.metadata[build_attribute_name(family, labels)] = normalise_extended_float(
            float(value)
        )


def _iterate_cells(
    ordered: xr.DataArray, dimensions: list[str]
) -> Iterator[tuple[dict[str, str], NDArray[np.float64]]]:
    """One slice per label combination of ``dimensions``, the leading dimensions of
    ``ordered``: a number, or the timesteps when ``ordered`` has them last."""
    values = np.asarray(ordered.values, dtype=np.float64)
    coordinates = [
        [str(label) for label in ordered.coords[dimension].values] for dimension in dimensions
    ]
    for position in itertools.product(*(range(len(labels)) for labels in coordinates)):
        labels = {
            dimension: coordinates[index][at]
            for index, (dimension, at) in enumerate(zip(dimensions, position, strict=True))
        }
        yield labels, values[position]


def _build_constant(target: _Target, attribute: str, value: NDArray[np.float64]) -> SolvedParameter:
    number = normalise_extended_float(float(value))
    return SolvedParameter(
        target.component_type,
        target.name,
        Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(number,)),
    )


def _build_frames(
    columns: Mapping[tuple[str, str], dict[str, NDArray[np.float64]]], timesteps: Sequence[str]
) -> Iterator[SolvedFrame]:
    """Each column is a numpy slice, so no solved number becomes a Python float."""
    for (component_type, attribute), by_name in sorted(columns.items()):
        kept = {
            name: values for name, values in sorted(by_name.items()) if not np.isnan(values).all()
        }
        if kept:
            frame = pd.DataFrame(kept, index=pd.Index(list(timesteps)))
            yield SolvedFrame(component_type, attribute, frame)
