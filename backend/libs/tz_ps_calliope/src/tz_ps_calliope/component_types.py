"""Calliope's four component types, built from the registry.

Calliope declares no level for a parameter, so every input is declared on every type
except the names below; the whole-network checks then refuse a family held at two levels.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Mapping
from typing import Final

from tz_ps_models import (
    ComponentType,
    ParameterGroup,
    PortFamily,
    build_group_order,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueType,
)

from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_calliope.attribute_names import sort_dimensions
from tz_ps_calliope.registry import Dtype, Entry, EntryKind, Registry
from tz_ps_calliope.registry.attribute_groups import (
    GROUP_BY_NAME,
    PAIRED_INPUTS,
    POSITION_BY_NAME,
)
from tz_ps_calliope.registry.default_fields import find_default_rank
from tz_ps_calliope.registry.field_names import DISPLAY_NAMES
from tz_ps_calliope.registry.type_display import DISPLAY_BY_URL_TOKEN

logger = logging.getLogger(__name__)

GLOBAL: Final = "Global"
NODE: Final = "Node"
TECH: Final = "Tech"
TECH_NODE: Final = "TechNode"

TECH_ONLY_INPUTS: Final = frozenset(
    {"base_tech", "carrier_in", "carrier_out", "carrier_export", "link_from", "link_to"}
)
NODE_ONLY_INPUTS: Final = frozenset({"latitude", "longitude"})
# Free text Calliope carries for a tech but its maths never reads; `name` would also
# collide with the component's own name.
FREE_TEXT: Final = frozenset({"name", "color"})
# Calliope works these out from the model itself, so a value written here would be ignored.
DERIVED_INPUTS: Final = frozenset(
    {"active", "cluster_first_timestep", "lookup_cluster_last_timestep"}
)

# Values of a component as a whole, which Calliope indexes by no further dimension.
_NOT_FAMILIES: Final = frozenset({"base_tech", "link_from", "link_to", "latitude", "longitude"})

# timesteps is the series' own axis; nodes and techs are what the component already is,
# so naming them would put one value in two places at export.
UNNAMEABLE_DIMENSIONS: Final[Mapping[str, frozenset[str]]] = {
    GLOBAL: frozenset({"timesteps", "nodes", "techs"}),
    NODE: frozenset({"timesteps", "nodes", "techs"}),
    TECH: frozenset({"timesteps", "techs"}),
    TECH_NODE: frozenset({"timesteps", "nodes", "techs"}),
}

_TYPES: Final = (
    (GLOBAL, "globals", "Settings and values for the whole model; at most one, named global."),
    (NODE, "nodes", "A location."),
    (TECH_NODE, "tech_nodes", "A technology at one node, named tech@node."),
    (TECH, "techs", "A technology, with the values it holds at every node."),
)

_INPUT_KINDS: Final = frozenset({EntryKind.PARAMETER, EntryKind.LOOKUP})

_KINDS: Final[Mapping[EntryKind, AttributeKind]] = {
    EntryKind.PARAMETER: AttributeKind.INPUT,
    EntryKind.LOOKUP: AttributeKind.INPUT,
    EntryKind.SETTING: AttributeKind.INPUT,
    EntryKind.VARIABLE: AttributeKind.VARIABLE,
    EntryKind.GLOBAL_EXPRESSION: AttributeKind.RESULT,
    EntryKind.POSTPROCESSED: AttributeKind.RESULT,
}

_VALUE_TYPES: Final[Mapping[Dtype | None, ValueType]] = {
    None: ValueType.FLOAT,
    Dtype.FLOAT: ValueType.FLOAT,
    Dtype.INTEGER: ValueType.INT,
    Dtype.BOOL: ValueType.BOOL,
    Dtype.STRING: ValueType.STRING,
    Dtype.DATETIME: ValueType.STRING,
}


def build_component_types(registry: Registry) -> tuple[ComponentType, ...]:
    return tuple(
        _build_component_type(registry, name, url_token, description)
        for name, url_token, description in _TYPES
    )


def build_family_pattern(family: str) -> str:
    return rf"^{re.escape(family)}\[[^\[\]]+\](?![\s\S])"


def _build_component_type(
    registry: Registry, name: str, url_token: str, description: str
) -> ComponentType:
    declared = _list_declared_entries(registry, name)
    declared_inputs = {
        entry.name for entry in declared if entry.kind in _INPUT_KINDS | {EntryKind.SETTING}
    }
    parameter_types = (
        *_build_identity_fields(name),
        *(_build_parameter_type(name, entry, declared_inputs) for entry in declared),
    )
    return ComponentType(
        name=name,
        framework_name=FRAMEWORK_NAME,
        url_token=url_token,
        description=description,
        display=DISPLAY_BY_URL_TOKEN[url_token],
        # A TechNode inherits its Tech's attributes, and an unset lookup such as
        # ``source_unit`` reads as nothing, not as its default.
        has_resolved_attributes=True,
        parameter_types=tuple(
            build_group_order(
                parameter_types,
                name=lambda p: p.name,
                is_input=lambda p: not p.is_output_field,
                group=lambda p: p.group,
                paired_input=lambda p: p.paired_input,
                rank=lambda p: POSITION_BY_NAME.get(p.name, -1),
            )
        ),
        port_families=tuple(_build_families(declared, name)),
    )


def _list_declared_entries(registry: Registry, type_name: str) -> list[Entry]:
    return [entry for entry in registry.entries.values() if _is_declared_on(entry, type_name)]


def _is_declared_on(entry: Entry, type_name: str) -> bool:
    if entry.kind is EntryKind.SETTING:
        return type_name == GLOBAL
    if entry.kind in _INPUT_KINDS:
        return _is_input_declared_on(entry.name, type_name)
    return type_name in _list_output_levels(entry.foreach)


def _is_input_declared_on(name: str, type_name: str) -> bool:
    if name in DERIVED_INPUTS:
        return False
    if name in TECH_ONLY_INPUTS:
        return type_name == TECH
    if name in NODE_ONLY_INPUTS:
        return type_name == NODE
    return True


def _list_output_levels(foreach: Iterable[str]) -> frozenset[str]:
    """A transmission tech has no TechNode, so an output over nodes and techs is
    declared on Tech too, where it is named with nodes=."""
    over = set(foreach)
    if {"nodes", "techs"} <= over:
        return frozenset({TECH_NODE, TECH})
    if "techs" in over:
        return frozenset({TECH})
    if "nodes" in over:
        return frozenset({NODE})
    return frozenset()


def _build_identity_fields(type_name: str) -> tuple[ParameterType, ...]:
    if type_name != TECH_NODE:
        return ()
    return (
        _build_reference_field(type_name, "tech", TECH),
        _build_reference_field(type_name, "node", NODE),
    )


def _build_reference_field(type_name: str, name: str, target: str) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK_NAME,
        value_type=ValueType.STRING,
        display_name=name.capitalize(),
        description=f"The {target} this is at.",
        is_output_field=False,
        kind=AttributeKind.INPUT,
        required=True,
        references=_build_required_reference(target),
        default_rank=find_default_rank(type_name, name),
        group=ParameterGroup.BASICS,
    )


def _build_required_reference(target: str) -> FieldReference:
    return FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=(target,),
        strength=ReferenceStrength.REQUIRED,
    )


def _build_parameter_type(type_name: str, entry: Entry, declared_inputs: set[str]) -> ParameterType:
    is_output = entry.kind not in _INPUT_KINDS and entry.kind is not EntryKind.SETTING
    paired_input = None
    if is_output:
        paired_input = next(
            (name for name in PAIRED_INPUTS.get(entry.name, ()) if name in declared_inputs), None
        )
    grouped_by = paired_input or entry.name
    group = GROUP_BY_NAME.get(grouped_by)
    if group is None:
        logger.warning(
            "%s.%s: no attribute group, so it is listed under Operation; add %r to "
            "tz_ps_calliope/registry/attribute_groups.py.",
            type_name,
            entry.name,
            grouped_by,
        )
        group = ParameterGroup.OPERATION
    return ParameterType(
        name=entry.name,
        framework_name=FRAMEWORK_NAME,
        value_type=_VALUE_TYPES[entry.dtype],
        series_support=_find_series_support(entry, is_output),
        display_name=_build_display_name(entry),
        description=entry.description or "",
        is_output_field=is_output,
        kind=_KINDS[entry.kind],
        unit=entry.unit,
        default=entry.default,
        required=entry.name == "base_tech",
        references=_build_required_reference(NODE)
        if entry.name in ("link_from", "link_to")
        else None,
        default_rank=find_default_rank(type_name, entry.name),
        group=group,
        paired_input=paired_input,
    )


def _build_display_name(entry: Entry) -> str:
    named = DISPLAY_NAMES.get(entry.name)
    if named is not None:
        return named
    if entry.title:
        return entry.title.removesuffix(".")
    return entry.name[:1].upper() + entry.name[1:].replace("_", " ")


def _find_series_support(entry: Entry, is_output: bool) -> SeriesSupport:
    if is_output:
        return SeriesSupport.REQUIRED if "timesteps" in entry.foreach else SeriesSupport.NONE
    return SeriesSupport.OPTIONAL if entry.series else SeriesSupport.NONE


def _build_families(entries: Iterable[Entry], type_name: str) -> list[PortFamily]:
    return [
        PortFamily(
            name=entry.name,
            base=entry.name,
            input=entry.kind in _INPUT_KINDS,
            pattern=build_family_pattern(entry.name),
            members=_build_members(entry, type_name),
        )
        for entry in entries
        if entry.kind is not EntryKind.SETTING and entry.name not in _NOT_FAMILIES
    ]


def _build_members(entry: Entry, type_name: str) -> str:
    """The registry declares no dimensions for an input, which may name any the maths
    declares, but an output is solved over its ``foreach``."""
    if entry.kind in _INPUT_KINDS:
        return f"{entry.name}[dimension=label, …]"
    named = sort_dimensions(set(entry.foreach) - UNNAMEABLE_DIMENSIONS[type_name])
    if not named:
        return "none"
    return f"{entry.name}[{', '.join(f'{dimension}=…' for dimension in named)}]"
