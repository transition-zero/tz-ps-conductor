from __future__ import annotations

import math
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from functools import cache
from typing import Protocol

from tz_ps_expressions import (
    AttributeKind,
    ConstraintSyntaxError,
    Filter,
    ParsedConstraint,
    Quantity,
    Sense,
    as_linear_constraint,
    parse_constraint,
)
from tz_ps_models import (
    ComponentType,
    ConstraintQuantity,
    ConstraintVocabulary,
    NetworkModel,
    ProblemSeverity,
)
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

    @property
    def extendable_attribute(self) -> str | None:
        return f"{self.attribute}_extendable" if self.kind is QuantityKind.CAPACITY else None


@dataclass(frozen=True)
class QuantityMatches:
    """The names of the components a quantity matches, apart by whether each is a decision
    variable of the solve or a constant."""

    variables: tuple[str, ...]
    constants: tuple[str, ...]


@dataclass(frozen=True)
class ResolvedTerm:
    coefficient: float
    quantity: Quantity
    definition: QuantityDefinition


@dataclass(frozen=True)
class ResolvedConstraint:
    """``sum(terms) <sense> constant``, every quantity moved to the left."""

    terms: tuple[ResolvedTerm, ...]
    sense: Sense
    constant: float


class ComponentValues(Protocol):
    """A component's static values by attribute: a dict, or a row of a PyPSA static frame."""

    def get(self, key: str, /) -> object: ...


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


def find_quantity_definition(name: str) -> QuantityDefinition | None:
    return build_vocabulary().get(name)


def select_matches(
    definition: QuantityDefinition,
    quantity: Quantity,
    components: Iterable[tuple[str, ComponentValues]],
) -> QuantityMatches:
    """The components of ``definition``'s type that every filter of ``quantity`` admits.
    ``components`` are that type's, by name; a solve passes the rows of the PyPSA network's
    static frame, so a check and a solve resolve a quantity alike. A value is compared as
    text, exactly."""
    variables: list[str] = []
    constants: list[str] = []
    for name, values in components:
        if not all(_admits(definition, name, values, each) for each in quantity.filters):
            continue
        if _is_variable(definition, values):
            variables.append(name)
        else:
            constants.append(name)
    return QuantityMatches(tuple(variables), tuple(constants))


def iterate_active_components(
    components: Iterable[tuple[str, ComponentValues]],
) -> Iterator[tuple[str, ComponentValues]]:
    """PyPSA makes no variable for an inactive component and leaves it out of the solve, so
    a check leaves it out too. An unset ``active`` is PyPSA's default, True."""
    for name, values in components:
        held = values.get(ACTIVE_ATTRIBUTE)
        if held is None or bool(held):
            yield name, values


def _admits(
    definition: QuantityDefinition,
    name: str,
    values: ComponentValues,
    wanted: Filter,
) -> bool:
    held = _read_text(definition, name, values, wanted.key)
    return held is not None and held in wanted.values


def _read_text(
    definition: QuantityDefinition, name: str, values: ComponentValues, key: str
) -> str | None:
    if key == NAME_KEY:
        return name
    held = values.get(definition.filter_attributes[key])
    return None if held is None else str(held)


def _is_variable(definition: QuantityDefinition, values: ComponentValues) -> bool:
    if definition.kind is QuantityKind.DISPATCH:
        return True
    switch = definition.extendable_attribute
    return switch is not None and bool(values.get(switch))


def list_linear_problems(network: NetworkModel, parsed: ParsedConstraint) -> list[Finding]:
    """The findings of a constraint in the linear form, one quantity at a time."""
    return [
        finding
        for quantity in _list_quantities(parsed)
        for finding in _check_quantity(network, quantity)
    ]


def list_linear_match_counts(
    network: NetworkModel, parsed: ParsedConstraint
) -> list[tuple[str, int, int, int]] | None:
    """Each quantity's name, position, variables and constants, or None when a name or a
    key does not resolve."""
    rows = []
    for quantity in _list_quantities(parsed):
        definition = find_quantity_definition(quantity.name)
        if definition is None or _list_key_errors(definition, quantity):
            return None
        matches = select_matches(definition, quantity, _list_component_values(network, definition))
        rows.append(
            (quantity.name, quantity.position, len(matches.variables), len(matches.constants))
        )
    return rows


def resolve_linear_constraint(expression: str) -> ResolvedConstraint | None:
    """None when the expression does not parse, or names a quantity or filter key the
    vocabulary does not hold."""
    try:
        normalised = as_linear_constraint(parse_constraint(expression))
    except ConstraintSyntaxError:
        return None
    if normalised is None:
        return None
    terms = []
    for term in normalised.terms:
        definition = find_quantity_definition(term.quantity.name)
        if definition is None or _list_key_errors(definition, term.quantity):
            return None
        terms.append(ResolvedTerm(term.coefficient, term.quantity, definition))
    return ResolvedConstraint(tuple(terms), normalised.sense, normalised.constant)


def _list_quantities(parsed: ParsedConstraint) -> list[Quantity]:
    linear = as_linear_constraint(parsed)
    return [] if linear is None else [term.quantity for term in linear.terms]


Finding = tuple[str, int, ProblemSeverity]


def _check_quantity(network: NetworkModel, quantity: Quantity) -> list[Finding]:
    definition = find_quantity_definition(quantity.name)
    if definition is None:
        return [_build_unknown_quantity_finding(quantity)]
    errors = _list_key_errors(definition, quantity)
    if errors:
        return errors
    return _list_unmatched(definition, quantity, _list_component_values(network, definition))


def _build_unknown_quantity_finding(quantity: Quantity) -> Finding:
    type_name = quantity.component_type
    if not any(declared.name == type_name for declared in component_types):
        message = f"PyPSA has no component type `{type_name}`."
        return (message, quantity.component_type_position, ProblemSeverity.ERROR)
    message = build_unknown_quantity_message(type_name, quantity.name)
    return (message, quantity.attribute_position, ProblemSeverity.ERROR)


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


def _list_key_errors(definition: QuantityDefinition, quantity: Quantity) -> list[Finding]:
    taken = build_name_list([f"`{key}`" for key in definition.filter_attributes], "or")
    return [
        (
            f"{definition.component_type} cannot be filtered by `{each.key}`. Use {taken}.",
            each.position,
            ProblemSeverity.ERROR,
        )
        for each in quantity.filters
        if each.key not in definition.filter_attributes
    ]


def _list_unmatched(
    definition: QuantityDefinition,
    quantity: Quantity,
    components: list[tuple[str, ComponentValues]],
) -> list[Finding]:
    warnings: list[Finding] = []
    for each in quantity.filters:
        held = {_read_text(definition, name, values, each.key) for name, values in components}
        warnings += [
            (_describe_unheld(definition, each.key, value), each.position, ProblemSeverity.WARNING)
            for value in each.values
            if value not in held
        ]
    if warnings:
        return warnings
    matches = select_matches(definition, quantity, components)
    if matches.variables or matches.constants:
        return _list_unset_inputs(definition, quantity, components, matches)
    if not components:
        message = f"The network holds no {definition.component_type}."
    else:
        message = f"No {definition.component_type} matches all of these filters."
    return [(message, quantity.position, ProblemSeverity.WARNING)]


def _list_unset_inputs(
    definition: QuantityDefinition,
    quantity: Quantity,
    components: list[tuple[str, ComponentValues]],
    matches: QuantityMatches,
) -> list[Finding]:
    declared = next(found for found in component_types if found.name == definition.component_type)
    parameter_type = declared.find_parameter_type(definition.attribute)
    if (
        definition.kind is not QuantityKind.INPUT
        or parameter_type is None
        or not has_no_value_by_default(parameter_type)
    ):
        return []
    matched = set(matches.constants)
    for name, values in components:
        if name in matched and values.get(definition.attribute) is None:
            message = build_unset_input_message(
                definition.component_type, name, definition.attribute
            )
            return [(message, quantity.position, ProblemSeverity.ERROR)]
    return []


def _describe_unheld(definition: QuantityDefinition, key: str, value: str) -> str:
    if key == NAME_KEY:
        return f"No {definition.component_type} is named `{value}`."
    attribute = definition.filter_attributes[key]
    return f"No {definition.component_type} has {attribute} `{value}`."


def _list_component_values(
    network: NetworkModel, definition: QuantityDefinition
) -> list[tuple[str, ComponentValues]]:
    attributes = [*definition.filter_attributes.values(), ACTIVE_ATTRIBUTE]
    if definition.kind is QuantityKind.INPUT:
        attributes.append(definition.attribute)
    if definition.extendable_attribute is not None:
        attributes.append(definition.extendable_attribute)
    held = (
        (
            component.name,
            {attribute: getattr(component, attribute, None) for attribute in attributes},
        )
        for component in network.list_components(definition.component_type)
    )
    return list(iterate_active_components(held))


def build_name_list(items: Sequence[str], conjunction: str) -> str:
    if len(items) < 2:
        return "".join(items)
    return f"{', '.join(items[:-1])} {conjunction} {items[-1]}"
