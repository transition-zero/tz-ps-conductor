from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from functools import cache

from tz_ps_models import ComponentType, ConstraintQuantity, ConstraintVocabulary
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.float_array import normalise_metadata_value
from tz_ps_models.parameter import ParameterType, SeriesSupport, ValueType

from tz_ps_pypsa.models import component_types

NAME_KEY = "name"
ACTIVE_ATTRIBUTE = "active"


class QuantityKind(StrEnum):
    CAPACITY = "capacity"
    """A variable for an extendable component, a constant for a fixed one."""
    DISPATCH = "dispatch"
    """A variable at every timestep."""
    INPUT = "input"
    """A constant."""


@dataclass(frozen=True)
class QuantityDefinition:
    component_type: str
    attribute: str
    kind: QuantityKind
    filter_attributes: Mapping[str, str]
    """Each filter key the type takes, and the attribute it reads. A type with no ``bus``
    reads its ``bus0`` for that key, so a branch is filtered by the bus it starts at, and
    takes ``bus0`` and ``bus1`` by name as well."""

    @property
    def name(self) -> str:
        return f"{self.component_type}.{self.attribute}"

    @property
    def attribute_kind(self) -> AttributeKind:
        return AttributeKind.INPUT if self.kind is QuantityKind.INPUT else AttributeKind.VARIABLE


@cache
def build_vocabulary() -> Mapping[str, QuantityDefinition]:
    """Every ``Type.attr`` a PyPSA constraint may name, from each attribute's kind: each
    type's variables, then its numeric inputs that may vary over time, in the order the
    types and their attributes are declared."""
    vocabulary: dict[str, QuantityDefinition] = {}
    for declared in component_types:
        filter_attributes = build_filter_attributes(declared)
        named = [
            *(found for found in declared.parameter_types if found.kind is AttributeKind.VARIABLE),
            *(found for found in declared.parameter_types if _is_varying_input(found)),
        ]
        for parameter_type in named:
            definition = QuantityDefinition(
                declared.name,
                parameter_type.name,
                _find_quantity_kind(parameter_type),
                filter_attributes,
            )
            vocabulary[definition.name] = definition
    return vocabulary


def _is_varying_input(parameter_type: ParameterType) -> bool:
    return (
        parameter_type.kind is AttributeKind.INPUT
        and parameter_type.value_type in (ValueType.FLOAT, ValueType.INT)
        and parameter_type.series_support is not SeriesSupport.NONE
    )


def has_no_value_by_default(parameter_type: ParameterType) -> bool:
    """PyPSA reads an unset input whose default is NaN as having no value, so a constraint
    summing it compiles a right-hand side of NaN, which the solver drops."""
    default = normalise_metadata_value(parameter_type.default)
    return default is None or (isinstance(default, float) and math.isnan(default))


def build_unset_input_message(component_type: str, name: str, attribute: str) -> str:
    return f"{component_type} `{name}` has no {attribute}, and {attribute} has no default."


def _find_quantity_kind(parameter_type: ParameterType) -> QuantityKind:
    if parameter_type.kind is AttributeKind.INPUT:
        return QuantityKind.INPUT
    return QuantityKind.DISPATCH if parameter_type.is_output_field else QuantityKind.CAPACITY


@cache
def build_constraint_vocabulary() -> ConstraintVocabulary:
    quantities = tuple(
        ConstraintQuantity(
            name=definition.name,
            kind=definition.attribute_kind,
            filter_keys=tuple(definition.filter_attributes),
        )
        for definition in build_vocabulary().values()
    )
    filter_keys = dict.fromkeys(key for quantity in quantities for key in quantity.filter_keys)
    return ConstraintVocabulary(quantities=quantities, filter_keys=tuple(filter_keys))


def _declares(declared: ComponentType, attribute: str) -> bool:
    return declared.find_parameter_type(attribute) is not None


def build_filter_attributes(declared: ComponentType) -> dict[str, str]:
    attributes = {NAME_KEY: NAME_KEY}
    if _declares(declared, "carrier"):
        attributes["carrier"] = "carrier"
    if _declares(declared, "bus"):
        attributes["bus"] = "bus"
    elif _declares(declared, "bus0"):
        attributes["bus"] = "bus0"
        attributes.update({end: end for end in ("bus0", "bus1") if _declares(declared, end)})
    return attributes


def build_unknown_quantity_message(type_name: str, name: str) -> str:
    offered = [
        f"`{definition.name}`"
        for definition in build_vocabulary().values()
        if definition.component_type == type_name
    ]
    named = (
        f"{type_name}'s quantities are {build_name_list(offered, 'and')}."
        if offered
        else f"{type_name} has no quantity."
    )
    return f"`{name}` is not a quantity a constraint can use. {named}"


def build_name_list(items: Sequence[str], conjunction: str) -> str:
    if len(items) < 2:
        return "".join(items)
    return f"{', '.join(items[:-1])} {conjunction} {items[-1]}"
