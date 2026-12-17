from __future__ import annotations

from collections import defaultdict
from collections.abc import Hashable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, NamedTuple, Protocol, cast

import numpy as np
import pandas as pd
import pypsa
from tz_ps_models import ComponentModel, NetworkDimension, NetworkModel, Parameter
from tz_ps_models.derived_values import serialize_derived_values
from tz_ps_models.dimensions import WEIGHT
from tz_ps_models.parameter import ValueKind
from tz_ps_pypsa.stochastic_scenarios import (
    SCENARIO,
    find_scenario_member,
    find_stochastic_scenarios,
)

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


class SeriesFrame(Protocol):
    """The series of one component type under one attribute name, which is a member's
    name for a member: a row for each snapshot and a column for each component."""

    @property
    def component_type(self) -> str: ...

    @property
    def attribute(self) -> str: ...

    @property
    def frame(self) -> pd.DataFrame: ...


class _ModelFrame(NamedTuple):
    component_type: str
    attribute: str
    frame: pd.DataFrame


def build_pypsa_network(model: NetworkModel, *, keeps_results: bool = False) -> pypsa.Network:
    """The network a solve runs on: the model's stochastic scenarios are pypsa's, and a
    member is the value of its own scenario.

    ``keeps_results`` lays the results of a network with stochastic scenarios on it too,
    for a reader of a solved network. pypsa refuses to optimize such a network, so a solve
    leaves it False. A network with no scenarios keeps its results either way."""
    return _build_network(
        model, list(model.timesteps), find_stochastic_scenarios(model), keeps_results
    )


def build_pypsa_network_with_snapshots(
    model: NetworkModel, snapshots: Sequence[Hashable]
) -> pypsa.Network:
    """The network a file is written from. ``snapshots`` names the model's timesteps, one
    for each, in their order. It holds no scenarios: a member is a column of its own."""
    return _build_network(model, snapshots, None, False)


def _build_network(
    model: NetworkModel,
    snapshots: Sequence[Hashable],
    scenarios: NetworkDimension | None,
    keeps_results: bool,
) -> pypsa.Network:
    network = pypsa.Network()
    network.name = model.name
    if len(snapshots):
        # Before the components: pypsa aligns a series input against the snapshots the
        # network holds when the component is added, and invents one when it has none.
        network.set_snapshots(snapshots)
    _set_snapshot_weightings(network, model)
    # pypsa copies every frame to each scenario, so a network with scenarios takes its
    # series after them, as one frame that holds every scenario.
    held_back: list[SeriesFrame] | None = None if scenarios is None else []
    for component_type, components in _build_components_by_type(model).items():
        _add_one_type(network, component_type, components, held_back, model, keeps_results)
    if scenarios is not None and held_back is not None:
        _set_stochastic_scenarios(network, model, scenarios, keeps_results)
        set_series(network, model, held_back, keeps_results=keeps_results)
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
    network: pypsa.Network,
    component_type: str,
    components: Sequence[ComponentModel],
    held_back: list[SeriesFrame] | None,
    model: NetworkModel,
    keeps_results: bool,
) -> None:
    """One ``add`` for the whole type: pypsa charges its validation and its frame work
    once for each call, not once for each component. A list in ``held_back`` receives the
    series and keeps each member and each result out of the ``add``."""
    grouped = _GroupedComponents.build_from_components(
        components,
        scenarios_of=None if held_back is None else model,
        keeps_results=keeps_results,
    )
    _add_without_curves(network, component_type, grouped, held_back)
    for component in grouped.holding_a_curve:
        # A curve goes one component at a time: pypsa reads it as a mapping.
        network.add(component_type, component.name, **_build_pypsa_arguments(component))
    if grouped.holding_a_curve:
        _set_model_order(network.components[component_type], components)


def _add_without_curves(
    network: pypsa.Network,
    component_type: str,
    grouped: _GroupedComponents,
    held_back: list[SeriesFrame] | None,
) -> None:
    if grouped.names:
        statics = grouped.build_statics(_get_pypsa_defaults(network, component_type))
        network.add(component_type, grouped.names, **statics)
    for attribute, frame in grouped.build_series_frames(network.snapshots).items():
        if held_back is None:
            network.components[component_type].dynamic[attribute] = frame
        else:
            held_back.append(_ModelFrame(component_type, attribute, frame))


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
    scenarios_of: NetworkModel | None = None
    keeps_results: bool = False

    @classmethod
    def build_from_components(
        cls,
        components: Sequence[ComponentModel],
        *,
        scenarios_of: NetworkModel | None = None,
        keeps_results: bool = False,
    ) -> _GroupedComponents:
        grouped = cls(scenarios_of=scenarios_of, keeps_results=keeps_results)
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
            is_series = parameter.value_kind is ValueKind.SERIES
            if self._is_left_to_the_scenarios(component, parameter):
                continue
            held = self.series if is_series else self.statics
            held[parameter.attribute][component.name] = _build_pypsa_value(parameter)

    def _is_left_to_the_scenarios(self, component: ComponentModel, parameter: Parameter) -> bool:
        if self.scenarios_of is None:
            return False
        is_result = _is_result(self.scenarios_of, component.component_type, parameter.attribute)
        if is_result and not self.keeps_results:
            return True
        is_constant = parameter.value_kind is not ValueKind.SERIES
        return is_constant and find_scenario_member(parameter.attribute) is not None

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


def _is_result(model: NetworkModel, component_type: str, attribute: str) -> bool:
    """pypsa refuses to optimize a network whose earlier result differs between its
    scenarios, as ``p_nom_opt`` does where a fixed ``p_nom`` differs, so no result enters
    the build of a network to solve."""
    declared = model.find_component_type(component_type)
    return declared is not None and declared.is_output_attribute(attribute)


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


def set_series(
    network: pypsa.Network,
    model: NetworkModel,
    frames: Iterable[SeriesFrame],
    *,
    keeps_results: bool = False,
) -> None:
    """Lays each frame on ``network``, which ``build_pypsa_network`` built from ``model``.
    Where ``model`` holds stochastic scenarios, the frames of one attribute become one
    frame with a column for every scenario of each component named in any of them. A
    scenario takes its series member, else its constant member, else the series the
    scenarios share, else the constant the network holds for it. A frame of a result is
    left out unless ``keeps_results``, which must be what the build was given."""
    scenarios = find_stochastic_scenarios(model)
    if scenarios is None:
        for held in frames:
            network.components[held.component_type].dynamic[held.attribute] = held.frame
        return
    names = _build_scenario_names(scenarios)
    constants = _build_constant_members(model, names, keeps_results)
    shared: dict[_Family, pd.DataFrame] = {}
    members: dict[_Family, dict[str, pd.DataFrame]] = defaultdict(dict)
    for held in frames:
        if not keeps_results and _is_result(model, held.component_type, held.attribute):
            continue
        member = find_scenario_member(held.attribute)
        if member is None:
            shared[_Family(held.component_type, held.attribute)] = held.frame
        else:
            family = _Family(held.component_type, member.family)
            members[family][names[member.key]] = held.frame
    for family in sorted({*shared, *members}):
        network.components[family.component_type].dynamic[family.attribute] = _build_scenario_frame(
            network,
            family,
            shared.get(family),
            members.get(family, {}),
            constants.get(family, {}),
        )


class _Family(NamedTuple):
    component_type: str
    attribute: str


def _build_scenario_names(scenarios: NetworkDimension) -> dict[str, str]:
    """What pypsa calls each label, by the label's key."""
    return {label.key: label.name for label in scenarios.labels}


def _set_stochastic_scenarios(
    network: pypsa.Network, model: NetworkModel, scenarios: NetworkDimension, keeps_results: bool
) -> None:
    """After every component, because pypsa copies each component to every scenario, and
    a constant member is then the value of its own scenario's copy."""
    names = _build_scenario_names(scenarios)
    weights = scenarios.data[WEIGHT]
    network.set_scenarios(
        {names[label.key]: weight for label, weight in zip(scenarios.labels, weights, strict=True)}
    )
    for family, held in _build_constant_members(model, names, keeps_results).items():
        static = network.components[family.component_type].static
        values = pd.Series(held, dtype=float)
        if family.attribute in static.columns:
            values = values.astype(static[family.attribute].dtype)
        static.loc[list(held), family.attribute] = values.to_numpy()


def _build_constant_members(
    model: NetworkModel, names: Mapping[str, str], keeps_results: bool
) -> dict[_Family, dict[tuple[str, str], float]]:
    """Each constant member's value, by pypsa's scenario and the component's name."""
    constants: dict[_Family, dict[tuple[str, str], float]] = defaultdict(dict)
    for component in model.components:
        for parameter in component.parameters:
            if parameter.value_kind is not ValueKind.CONSTANT:
                continue
            is_result = _is_result(model, component.component_type, parameter.attribute)
            if is_result and not keeps_results:
                continue
            member = find_scenario_member(parameter.attribute)
            if member is not None:
                family = _Family(component.component_type, member.family)
                constants[family][(names[member.key], component.name)] = float(parameter.values[0])
    return constants


def _build_scenario_frame(
    network: pypsa.Network,
    family: _Family,
    shared: pd.DataFrame | None,
    members: Mapping[str, pd.DataFrame],
    constants: Mapping[tuple[str, str], float],
) -> pd.DataFrame:
    """A column for every scenario of each component named, so that no scenario depends on
    how pypsa fills a column the frame lacks."""
    components = list(
        dict.fromkeys(
            str(name)
            for frame in (shared, *members.values())
            if frame is not None
            for name in frame.columns
        )
    )
    static = network.components[family.component_type].static
    is_declared = family.attribute in static.columns
    scenarios = list(network.scenarios)
    values = np.empty((len(network.snapshots), len(scenarios) * len(components)))
    for scenario_index, scenario in enumerate(scenarios):
        own = members.get(scenario)
        for component_index, name in enumerate(components):
            column = scenario_index * len(components) + component_index
            if own is not None and name in own.columns:
                values[:, column] = own[name].to_numpy()
            elif (scenario, name) in constants:
                values[:, column] = constants[(scenario, name)]
            elif shared is not None and name in shared.columns:
                values[:, column] = shared[name].to_numpy()
            elif is_declared:
                values[:, column] = static.at[(scenario, name), family.attribute]
            else:
                values[:, column] = np.nan
    columns = pd.MultiIndex.from_product([scenarios, components], names=[SCENARIO, _NAME])
    return pd.DataFrame(values, index=network.snapshots, columns=columns)
