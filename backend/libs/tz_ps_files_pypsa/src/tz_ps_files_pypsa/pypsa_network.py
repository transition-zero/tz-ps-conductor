from __future__ import annotations

from collections import defaultdict
from collections.abc import Hashable, Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any, cast

import pandas as pd
import pypsa
from tz_ps_models import ComponentModel, NetworkModel, Parameter
from tz_ps_models.derived_values import serialize_derived_values
from tz_ps_models.parameter import ValueKind

# Where tz_ps_pypsa.constraint_import and tz_ps_pypsa.conductor_import read these back,
# and tz_ps_pypsa.dynamics reads that the network has no timesteps.
_CONDUCTOR = "conductor"
_CONSTRAINTS = "constraints"
_DERIVED_VALUES = "derived_values"
_DESCRIPTION = "description"
_HAS_TIMESTEPS = "has_timesteps"

# The column of pypsa's attribute table that holds an attribute's default, and the name
# pypsa gives the component axis of a static frame and of a dynamic frame.
_DEFAULT = "default"
_NAME = "name"


class UnexportableValueKindError(ValueError):
    def __init__(self, value_kind: object) -> None:
        super().__init__(f"no export for value kind {value_kind!r}")


def build_pypsa_network(model: NetworkModel) -> pypsa.Network:
    """Build a pypsa.Network from the canonical NetworkModel (the inverse of import)."""
    return build_pypsa_network_with_snapshots(model, list(model.timesteps))


def build_pypsa_network_with_snapshots(
    model: NetworkModel, snapshots: Sequence[Hashable]
) -> pypsa.Network:
    """``snapshots`` names the model's timesteps, one for each, in their order."""
    network = pypsa.Network()
    network.name = model.name
    if len(snapshots):
        # Before the components: pypsa aligns a series input against the snapshots the
        # network holds when the component is added, and invents one when it has none.
        network.set_snapshots(snapshots)
    _set_snapshot_weightings(network, model)
    for component_type, components in _build_components_by_type(model).items():
        _add_one_type(network, component_type, components)
    conductor = _build_conductor_meta(model)
    if conductor:
        network.meta = {_CONDUCTOR: conductor}
    return network


def _set_snapshot_weightings(network: pypsa.Network, model: NetworkModel) -> None:
    model.validate_snapshot_weightings()
    # The model holds only the weightings that are not 1, and PyPSA starts each at 1.
    for name, values in model.snapshot_weightings.items():
        network.snapshot_weightings[name] = list(values)


def _build_components_by_type(model: NetworkModel) -> dict[str, list[ComponentModel]]:
    grouped: dict[str, list[ComponentModel]] = defaultdict(list)
    for component in model.components:
        grouped[component.component_type].append(component)
    return grouped


def _add_one_type(
    network: pypsa.Network, component_type: str, components: Sequence[ComponentModel]
) -> None:
    """One ``add`` for the whole type: pypsa charges its validation and its frame work
    once for each call, not once for each component."""
    grouped = _GroupedComponents.build_from_components(components)
    _add_without_curves(network, component_type, grouped)
    for component in grouped.holding_a_curve:
        # A curve goes one component at a time: pypsa reads it as a mapping.
        network.add(component_type, component.name, **_build_pypsa_arguments(component))
    if grouped.holding_a_curve:
        _set_model_order(network.components[component_type], components)


def _add_without_curves(
    network: pypsa.Network, component_type: str, grouped: _GroupedComponents
) -> None:
    if grouped.names:
        statics = grouped.build_statics(_get_pypsa_defaults(network, component_type))
        network.add(component_type, grouped.names, **statics)
    for attribute, frame in grouped.build_series_frames(network.snapshots).items():
        network.components[component_type].dynamic[attribute] = frame


def _set_model_order(owned: pypsa.Components, components: Sequence[ComponentModel]) -> None:
    """A component holding a curve is added after the rest of its type, and pypsa reads
    the order of a type off its static frame, which an export then writes."""
    order = _build_component_names([component.name for component in components])
    owned.static = owned.static.reindex(order)
    for attribute, frame in list(owned.dynamic.items()):
        if len(frame.columns):
            owned.dynamic[attribute] = frame.reindex(columns=order[order.isin(frame.columns)])


@dataclass
class _GroupedComponents:
    names: list[str] = field(default_factory=list)
    statics: dict[str, dict[str, Any]] = field(default_factory=lambda: defaultdict(dict))
    series: dict[str, dict[str, Any]] = field(default_factory=lambda: defaultdict(dict))
    holding_a_curve: list[ComponentModel] = field(default_factory=list)

    @classmethod
    def build_from_components(cls, components: Sequence[ComponentModel]) -> _GroupedComponents:
        grouped = cls()
        for component in components:
            grouped._add_component(component)
        return grouped

    def _add_component(self, component: ComponentModel) -> None:
        if _holds_a_curve(component):
            self.holding_a_curve.append(component)
        else:
            self._add_inputs(component)

    def _add_inputs(self, component: ComponentModel) -> None:
        self.names.append(component.name)
        # metadata is a dynamic attribute bag; pypsa.add types each field individually.
        for attribute, value in component.metadata.items():
            self.statics[attribute][component.name] = value
        for parameter in component.parameters:
            held = self.series if parameter.value_kind is ValueKind.SERIES else self.statics
            held[parameter.attribute][component.name] = _build_pypsa_value(parameter)

    def build_statics(self, defaults: pd.Series) -> dict[str, Any]:
        """Each static over ``names``, because pypsa refuses one whose index is not those
        names: ``Series p_nom has an index which does not align with the passed names``."""
        return {
            attribute: pd.Series(held).reindex(
                self.names, fill_value=_build_fill_value(defaults, attribute)
            )
            for attribute, held in self.statics.items()
        }

    def build_series_frames(self, snapshots: pd.Index) -> dict[str, pd.DataFrame]:
        return {
            attribute: pd.DataFrame(held, index=snapshots, columns=_build_component_names(held))
            for attribute, held in self.series.items()
        }


def _build_component_names(names: Iterable[str]) -> pd.Index:
    """Named and of object dtype, as pypsa builds the component axis of a frame."""
    return pd.Index(names, name=_NAME, dtype=object)


def _holds_a_curve(component: ComponentModel) -> bool:
    return any(parameter.value_kind is ValueKind.CURVE for parameter in component.parameters)


def _get_pypsa_defaults(network: pypsa.Network, component_type: str) -> pd.Series:
    return cast(pd.Series, network.components[component_type].defaults[_DEFAULT])


def _build_fill_value(defaults: pd.Series, attribute: str) -> Any:
    """What pypsa writes where a component of the type does not set ``attribute``.

    A component with an attribute pypsa does not declare takes NaN, which is what a
    per-component ``add`` leaves in the column for every other component of the type.
    """
    if attribute in defaults.index:
        return defaults[attribute]
    return float("nan")


def _build_conductor_meta(model: NetworkModel) -> dict[str, Any]:
    conductor: dict[str, Any] = {}
    if model.description:
        conductor[_DESCRIPTION] = model.description
    if model.derived_values:
        conductor[_DERIVED_VALUES] = serialize_derived_values(model.derived_values)
    if model.constraints:
        conductor[_CONSTRAINTS] = _serialize_constraints(model)
    if not model.timesteps:
        # pypsa refuses an empty snapshot axis, so the network keeps its default `now`.
        conductor[_HAS_TIMESTEPS] = False
    return conductor


def _serialize_constraints(model: NetworkModel) -> list[dict[str, Any]]:
    return [constraint.model_dump() for constraint in model.constraints]


def _build_pypsa_arguments(component: ComponentModel) -> dict[str, Any]:
    inputs: dict[str, Any] = dict(component.metadata)
    for parameter in component.parameters:
        inputs[parameter.attribute] = _build_pypsa_value(parameter)
    return inputs


def _build_pypsa_value(parameter: Parameter) -> Any:
    """One parameter in the form `pypsa.Network.add` reads it back as.

    A curve must go as a mapping. Sent as a list of its y values, pypsa reads it
    as a per-timestep series on a curve-capable attribute: it stores the numbers
    in the dynamic frame, `has_piecewise` stays False, and the solve answers on
    numbers that meant breakpoints.
    """
    match parameter.value_kind:
        case ValueKind.CONSTANT:
            return float(parameter.values[0])
        case ValueKind.SERIES:
            return parameter.values
        case ValueKind.CURVE:
            return dict(zip(parameter.x_values.tolist(), parameter.values.tolist(), strict=True))
        case _:
            # Matched on the kind rather than defaulting to a series, so a kind
            # added later fails here instead of being silently mis-read.
            raise UnexportableValueKindError(parameter.value_kind)
