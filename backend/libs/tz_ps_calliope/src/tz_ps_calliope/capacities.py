"""The capacities Calliope's base maths decides, and what operate needs of them.

Operate makes each capacity a parameter, which Calliope reads under the capacity's own
name, so a network meets operate's needs when every capacity's minimum equals its maximum
and no storage is cyclic.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from typing import Any, Final

from tz_ps_models import ComponentModel, NetworkModel, ValueKind

from tz_ps_calliope.attribute_names import AttributeNameError, parse_attribute_name
from tz_ps_calliope.component_types import FREE_TEXT, GLOBAL, NODE, TECH, TECH_NODE
from tz_ps_calliope.constraints import is_transmission, read_carriers
from tz_ps_calliope.registry import load_registry
from tz_ps_calliope.rules import GLOBAL_NAME

CAPACITY_FAMILIES: Final = ("flow_cap", "storage_cap", "source_cap", "area_use", "purchased_units")

_CARRIER_FLAGS: Final = ("carrier_in", "carrier_out")
_LINKS: Final = ("link_from", "link_to")
_AREA_INPUTS: Final = ("area_use_min", "area_use_max", "area_use_per_flow_cap")
_PER_AREA: Final = "per_area"

_Labels = Mapping[str, str]


@dataclass(frozen=True)
class HeldInput:
    family: str
    dimensions: tuple[tuple[str, str], ...]
    value: Any


@dataclass(frozen=True)
class SharedInputs:
    """The constant inputs held on the Global and on each Node, which apply to every tech
    beneath them."""

    at_global: tuple[HeldInput, ...] = ()
    at_nodes: Mapping[str, tuple[HeldInput, ...]] = field(default_factory=dict)

    def read_value(self, node: str | None, family: str, labels: _Labels) -> Any:
        """The value held on ``node``'s Node, or on the Global for no node, else the
        default."""
        inputs = self.at_global if node is None else self.at_nodes.get(node, ())
        found = find_held_value((inputs,), family, labels)
        return _read_default(family) if found is None else found

    def find_level(self, family: str) -> str | None:
        """``GLOBAL`` or ``NODE`` when one holds ``family``; the rules hold a family at one
        level."""
        if any(held.family == family for held in self.at_global):
            return GLOBAL
        if any(held.family == family for inputs in self.at_nodes.values() for held in inputs):
            return NODE
        return None


@dataclass(frozen=True)
class CapacityHolder:
    """A TechNode, or a transmission Tech, which has none: what holds a tech's capacities
    at its nodes. ``levels`` holds the constant inputs a value is looked up in, the
    holder's before its Tech's; ``shared`` is looked in after them."""

    component: ComponentModel
    tech: ComponentModel
    levels: tuple[tuple[HeldInput, ...], ...]
    node: str | None = None
    """A TechNode's node; a transmission Tech's is the ``nodes`` label of each value."""
    shared: SharedInputs = field(default_factory=SharedInputs)

    @property
    def nodes(self) -> tuple[str, ...]:
        if self.node is not None:
            return (self.node,)
        return tuple(str(self.tech.metadata.get(link)) for link in _LINKS)

    def list_contexts(self) -> list[_Labels]:
        """The labels a value is read at for each node the holder stands at: none for a
        TechNode, and each end for a transmission Tech, whose Nodes may hold it."""
        if self.node is not None:
            return [{}]
        return [{"nodes": node} for node in self.nodes]

    def find_value(self, family: str, labels: _Labels) -> Any:
        """The value a held spelling of ``family`` gives at ``labels``, a spelling naming
        fewer dimensions applying to every label of the rest."""
        found = self.list_values(family, labels)
        return found[0] if found else None

    def list_values(self, family: str, labels: _Labels) -> list[Any]:
        """One value for each spelling of ``family`` that applies at ``labels``, from the
        first level holding any. Calliope applies one of several by the order it reads
        them, which no single read here can tell."""
        node = labels.get("nodes", self.node)
        node_level = self.shared.at_nodes.get(node, ()) if node is not None else ()
        return list_held_values((*self.levels, node_level, self.shared.at_global), family, labels)

    def read_value(self, family: str, labels: _Labels) -> Any:
        found = self.find_value(family, labels)
        return _read_default(family) if found is None else found

    def has_storage(self, labels: _Labels) -> bool:
        return self.tech.metadata.get("base_tech") == "storage" or bool(
            self.read_value("include_storage", labels)
        )


def find_held_value(levels: Iterable[Iterable[HeldInput]], family: str, labels: _Labels) -> Any:
    found = list_held_values(levels, family, labels)
    return found[0] if found else None


def list_held_values(
    levels: Iterable[Iterable[HeldInput]], family: str, labels: _Labels
) -> list[Any]:
    for level in levels:
        found = [
            held.value
            for held in level
            if held.family == family
            and all(labels.get(dimension) == label for dimension, label in held.dimensions)
        ]
        if found:
            return found
    return []


def list_capacity_holders(model: NetworkModel) -> list[CapacityHolder]:
    techs = {
        component.name: component
        for component in model.components
        if component.component_type == TECH
    }
    shared = _build_shared_inputs(model)
    at_tech = {name: _list_held_inputs(model, tech) for name, tech in techs.items()}
    holders: list[CapacityHolder] = []
    for component in model.components:
        tech = techs.get(str(component.metadata.get("tech")))
        if component.component_type == TECH_NODE and tech is not None and not is_transmission(tech):
            levels = (_list_held_inputs(model, component), at_tech[tech.name])
            node = str(component.metadata.get("node"))
            holders.append(CapacityHolder(component, tech, levels, node, shared))
    for tech in techs.values():
        if is_transmission(tech):
            holders.append(CapacityHolder(tech, tech, (at_tech[tech.name],), None, shared))
    return holders


def _build_shared_inputs(model: NetworkModel) -> SharedInputs:
    global_component = next(
        (
            component
            for component in model.components
            if component.component_type == GLOBAL and component.name == GLOBAL_NAME
        ),
        None,
    )
    return SharedInputs(
        at_global=() if global_component is None else _list_held_inputs(model, global_component),
        at_nodes={
            node.name: _list_held_inputs(model, node)
            for node in model.components
            if node.component_type == NODE
        },
    )


def _list_held_inputs(model: NetworkModel, component: ComponentModel) -> tuple[HeldInput, ...]:
    """Every constant input the component holds: in its body, in ``unmapped`` or as a
    constant parameter."""
    declared = model.find_component_type(component.component_type)
    held: dict[str, Any] = {
        **component.metadata,
        **{key: value for key, value in component.unmapped.items() if key not in FREE_TEXT},
        **{
            parameter.attribute: parameter.values[0]
            for parameter in component.parameters
            if parameter.value_kind is ValueKind.CONSTANT
        },
    }
    inputs: list[HeldInput] = []
    for attribute, value in held.items():
        if declared is not None and declared.is_output_attribute(attribute):
            continue
        try:
            parsed = parse_attribute_name(attribute)
        except AttributeNameError:
            continue
        inputs.append(HeldInput(parsed.family, parsed.dimensions, value))
    return tuple(inputs)


def is_every_capacity_fixed(model: NetworkModel) -> bool:
    return all(
        _is_same(minimum, maximum)
        for holder in list_capacity_holders(model)
        for family in CAPACITY_FAMILIES
        for cell in _iterate_cells(holder, family)
        for minimum in _read_values(holder, f"{family}_min", cell)
        for maximum in _read_values(holder, f"{family}_max", cell)
    )


def _read_values(holder: CapacityHolder, family: str, labels: _Labels) -> list[Any]:
    return holder.list_values(family, labels) or [_read_default(family)]


def has_cyclic_storage(model: NetworkModel) -> bool:
    return any(
        holder.has_storage(labels) and bool(holder.read_value("cyclic_storage", labels))
        for holder in list_capacity_holders(model)
        for labels in holder.list_contexts()
    )


def _iterate_cells(holder: CapacityHolder, family: str) -> Iterator[_Labels]:
    """Each cell at which the base maths decides ``family`` for this holder, as its
    variable's ``where`` reads."""
    if family == "flow_cap":
        yield from _iterate_flow_cells(holder)
        return
    yield from (labels for labels in holder.list_contexts() if _is_decided(holder, family, labels))


def _iterate_flow_cells(holder: CapacityHolder) -> Iterator[_Labels]:
    carriers = sorted(read_carriers(holder.tech, _CARRIER_FLAGS))
    if not is_transmission(holder.tech):
        yield from ({"carriers": carrier} for carrier in carriers)
        return
    yield from (
        {"carriers": carrier, "nodes": node} for carrier in carriers for node in holder.nodes
    )


def _is_decided(holder: CapacityHolder, family: str, labels: _Labels) -> bool:
    base_tech = holder.tech.metadata.get("base_tech")
    if family == "storage_cap":
        return holder.has_storage(labels)
    if family == "source_cap":
        return base_tech == "supply"
    if family == "area_use":
        units = (holder.read_value("sink_unit", labels), holder.read_value("source_unit", labels))
        held = any(_is_finite(holder.find_value(name, labels)) for name in _AREA_INPUTS)
        return held or _PER_AREA in units
    return bool(holder.read_value("cap_method", labels) == "integer")


def _is_finite(value: Any) -> bool:
    """Calliope reads an infinite input as absent where it decides which variables exist."""
    if value is None:
        return False
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return True


def _read_default(family: str) -> Any:
    entry = load_registry().entries.get(family)
    if entry is None:
        return None
    default = entry.default
    return float(default) if isinstance(default, str) and entry.dtype is None else default


def _is_same(minimum: Any, maximum: Any) -> bool:
    try:
        return float(minimum) == float(maximum)
    except (TypeError, ValueError):
        return False
