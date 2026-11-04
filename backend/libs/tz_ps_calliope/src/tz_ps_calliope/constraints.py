from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from functools import cache
from typing import Final

from tz_ps_expressions import (
    AttributeKind,
    ConstraintSyntaxError,
    ParsedConstraint,
    Quantity,
    Sense,
    as_linear_constraint,
    find_new_form_position,
    parse_constraint,
)
from tz_ps_models import (
    ComponentModel,
    ConstraintProblem,
    ConstraintQuantity,
    ConstraintVocabulary,
    CustomConstraint,
    NetworkModel,
    ProblemSeverity,
    QuantityMatchCount,
)

from tz_ps_calliope.attribute_names import AttributeNameError, parse_attribute_name
from tz_ps_calliope.component_types import NODE, TECH, TECH_NODE
from tz_ps_calliope.registry import EntryKind, load_registry
from tz_ps_calliope.rules import TRANSMISSION

NEW_FORM_MESSAGE = "Calliope does not take this form of constraint yet."
QUANTITY_NAMES: Final = ("flow_cap", "storage_cap", "flow_out", "flow_in")
HOLDER_TYPES: Final = (TECH_NODE, TECH)
_HOLDER_QUANTITIES: Final = {
    TECH_NODE: QUANTITY_NAMES,
    # A Tech holds results only for a transmission tech, and a transmission tech stores nothing.
    TECH: tuple(name for name in QUANTITY_NAMES if name != "storage_cap"),
}
"""The component types a solve places Calliope's results on: a transmission tech's on its
Tech, every other tech's on the TechNode that places it."""
TIMESTEPS: Final = "timesteps"

# Which carrier flags admit a carrier to each variable, as the `where` of its declaration in
# Calliope's base maths does.
_CARRIER_FLAGS: Final = {
    "flow_cap": ("carrier_in", "carrier_out"),
    "flow_out": ("carrier_out",),
    "flow_in": ("carrier_in",),
}
# A one-way link has no flow out at the node it leaves, and none in at the node it reaches.
_ONE_WAY_EXCLUDED_END: Final = {"flow_out": "link_from", "flow_in": "link_to"}
_SINGULAR: Final = {"techs": "tech", "nodes": "node", "carriers": "carrier"}


class QuantityKind(StrEnum):
    INVESTMENT = "investment"
    """One decision variable per entry."""
    DISPATCH = "dispatch"
    """One decision variable per entry and timestep, summed weighted by `timestep_weights`."""


@dataclass(frozen=True)
class QuantityDefinition:
    name: str
    kind: QuantityKind
    dimensions: tuple[str, ...]
    """The variable's dimensions other than timesteps, which are its filter keys."""


@dataclass(frozen=True)
class VariableEntry:
    """One index of a variable, timesteps aside, and the component that holds it: a
    TechNode, or a transmission Tech at either end."""

    component: str
    component_type: str
    labels: tuple[tuple[str, str], ...]

    def find_label(self, dimension: str) -> str | None:
        return dict(self.labels).get(dimension)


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


@dataclass(frozen=True)
class _Placement:
    component: str
    tech: ComponentModel
    node: str
    holder: ComponentModel


@cache
def build_vocabulary() -> Mapping[str, QuantityDefinition]:
    """Each of ``QUANTITY_NAMES`` the registry declares as a variable, with its dimensions
    as the registry gives them."""
    entries = load_registry().entries
    vocabulary: dict[str, QuantityDefinition] = {}
    for name in QUANTITY_NAMES:
        entry = entries.get(name)
        if entry is None or entry.kind is not EntryKind.VARIABLE:
            continue
        kind = QuantityKind.DISPATCH if TIMESTEPS in entry.foreach else QuantityKind.INVESTMENT
        dimensions = tuple(dimension for dimension in entry.foreach if dimension != TIMESTEPS)
        vocabulary[name] = QuantityDefinition(name, kind, dimensions)
    return vocabulary


@cache
def build_constraint_vocabulary() -> ConstraintVocabulary:
    quantities = tuple(
        ConstraintQuantity(
            name=f"{holder}.{definition.name}",
            kind=AttributeKind.VARIABLE,
            filter_keys=definition.dimensions,
        )
        for holder in HOLDER_TYPES
        for definition in build_vocabulary().values()
        if definition.name in _HOLDER_QUANTITIES[holder]
    )
    filter_keys = dict.fromkeys(key for quantity in quantities for key in quantity.filter_keys)
    return ConstraintVocabulary(quantities=quantities, filter_keys=tuple(filter_keys))


def find_quantity_definition(name: str) -> QuantityDefinition | None:
    return build_vocabulary().get(name)


def _find_definition(quantity: Quantity) -> QuantityDefinition | None:
    if quantity.component_type not in HOLDER_TYPES:
        return None
    return find_quantity_definition(quantity.attribute)


def list_variable_entries(
    network: NetworkModel, definition: QuantityDefinition
) -> list[VariableEntry]:
    """The indexes Calliope gives the variable on this network, read from how Composer
    places techs at nodes. Custom maths that changes a variable's `where` is not seen."""
    entries: list[VariableEntry] = []
    for placement in _iterate_placements(network):
        for carrier in _list_carriers(definition, placement):
            labels = {"nodes": placement.node, "techs": placement.tech.name, "carriers": carrier}
            entries.append(
                VariableEntry(
                    placement.component,
                    placement.holder.component_type,
                    tuple(
                        (dimension, label)
                        for dimension in definition.dimensions
                        if (label := labels.get(dimension)) is not None
                    ),
                )
            )
    return entries


def select_matches(
    quantity: Quantity, entries: Iterable[VariableEntry]
) -> tuple[VariableEntry, ...]:
    """The entries of ``quantity``'s component type that every filter admits; a label is
    compared exactly."""
    return tuple(
        entry
        for entry in _list_held_by(quantity, entries)
        if all(entry.find_label(wanted.key) in wanted.values for wanted in quantity.filters)
    )


def _list_held_by(quantity: Quantity, entries: Iterable[VariableEntry]) -> list[VariableEntry]:
    return [entry for entry in entries if entry.component_type == quantity.component_type]


def list_constraint_problems(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(index, constraint.name, refusal.message, refusal.position)
            )
            continue
        new_form = find_new_form_position(parsed)
        if new_form is not None:
            problems.append(ConstraintProblem(index, constraint.name, NEW_FORM_MESSAGE, new_form))
            continue
        for quantity in _list_quantities(parsed):
            problems += [
                ConstraintProblem(index, constraint.name, message, position, severity)
                for message, position, severity in _check_quantity(network, quantity)
            ]
    return problems


def count_quantity_matches(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[QuantityMatchCount]:
    """A quantity's variables are the components holding at least one entry it matches.
    Calliope has no constant quantity."""
    counts: list[QuantityMatchCount] = []
    for index, constraint in enumerate(constraints):
        resolved = _resolve_quantities(constraint.expression)
        if resolved is None:
            continue
        for quantity, definition in resolved:
            matches = select_matches(quantity, list_variable_entries(network, definition))
            components = {entry.component for entry in matches}
            counts.append(
                QuantityMatchCount(
                    index, constraint.name, quantity.name, quantity.position, len(components), 0
                )
            )
    return counts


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
        definition = _find_definition(term.quantity)
        if definition is None or _list_key_errors(definition, term.quantity):
            return None
        terms.append(ResolvedTerm(term.coefficient, term.quantity, definition))
    return ResolvedConstraint(tuple(terms), normalised.sense, normalised.constant)


def _resolve_quantities(expression: str) -> list[tuple[Quantity, QuantityDefinition]] | None:
    try:
        parsed = parse_constraint(expression)
    except ConstraintSyntaxError:
        return None
    resolved = []
    if find_new_form_position(parsed) is not None:
        return None
    for quantity in _list_quantities(parsed):
        definition = _find_definition(quantity)
        if definition is None or _list_key_errors(definition, quantity):
            return None
        resolved.append((quantity, definition))
    return resolved


def _list_quantities(parsed: ParsedConstraint) -> list[Quantity]:
    linear = as_linear_constraint(parsed)
    return [] if linear is None else [term.quantity for term in linear.terms]


_Finding = tuple[str, int, ProblemSeverity]


def _check_quantity(network: NetworkModel, quantity: Quantity) -> list[_Finding]:
    if quantity.component_type not in HOLDER_TYPES:
        holders = _join([f"`{holder}`" for holder in HOLDER_TYPES], "or")
        message = f"Calliope has no quantity on `{quantity.component_type}`. Use {holders}."
        return [(message, quantity.component_type_position, ProblemSeverity.ERROR)]
    definition = find_quantity_definition(quantity.attribute)
    if definition is None:
        offered = _join([f"`{name}`" for name in build_vocabulary()], "or")
        message = f"Calliope has no quantity `{quantity.attribute}`. Use {offered}."
        return [(message, quantity.attribute_position, ProblemSeverity.ERROR)]
    errors = _list_key_errors(definition, quantity)
    if errors:
        return errors
    return _list_unmatched(definition, quantity, list_variable_entries(network, definition))


def _list_key_errors(definition: QuantityDefinition, quantity: Quantity) -> list[_Finding]:
    taken = _join([f"`{key}`" for key in definition.dimensions], "or")
    return [
        (
            f"`{definition.name}` cannot be filtered by `{wanted.key}`. Use {taken}.",
            wanted.position,
            ProblemSeverity.ERROR,
        )
        for wanted in quantity.filters
        if wanted.key not in definition.dimensions
    ]


def _list_unmatched(
    definition: QuantityDefinition, quantity: Quantity, entries: list[VariableEntry]
) -> list[_Finding]:
    warnings: list[_Finding] = []
    entries = _list_held_by(quantity, entries)
    for wanted in quantity.filters:
        held = {entry.find_label(wanted.key) for entry in entries}
        warnings += [
            (
                f"`{definition.name}` covers no {_SINGULAR.get(wanted.key, wanted.key)} `{value}`.",
                wanted.position,
                ProblemSeverity.WARNING,
            )
            for value in wanted.values
            if value not in held
        ]
    if warnings or select_matches(quantity, entries):
        return warnings
    if not entries:
        message = f"The network holds nothing `{definition.name}` covers."
    else:
        message = f"`{definition.name}` covers nothing that matches all of these filters."
    return [(message, quantity.position, ProblemSeverity.WARNING)]


def _iterate_placements(network: NetworkModel) -> Iterator[_Placement]:
    """Each tech at each node where Calliope makes it active. A transmission tech has no
    TechNode and stands at both ends of its link."""
    by_type: defaultdict[str, list[ComponentModel]] = defaultdict(list)
    for component in network.components:
        by_type[component.component_type].append(component)
    nodes = {node.name for node in by_type[NODE] if _is_active(node)}
    techs = {tech.name: tech for tech in by_type[TECH] if _is_active(tech)}
    for tech_node in by_type[TECH_NODE]:
        tech = techs.get(str(tech_node.metadata.get("tech")))
        node = str(tech_node.metadata.get("node"))
        if (
            tech is not None
            and not _is_transmission(tech)
            and node in nodes
            and _is_active(tech_node)
        ):
            yield _Placement(tech_node.name, tech, node, tech_node)
    for tech in techs.values():
        if _is_transmission(tech):
            for end in ("link_from", "link_to"):
                node = str(tech.metadata.get(end))
                if node in nodes:
                    yield _Placement(tech.name, tech, node, tech)


def _list_carriers(definition: QuantityDefinition, placement: _Placement) -> list[str | None]:
    if definition.name == "storage_cap":
        return [None] if _is_storage(placement) else []
    flags = _CARRIER_FLAGS.get(definition.name, ())
    excluded_end = _ONE_WAY_EXCLUDED_END.get(definition.name)
    tech = placement.tech
    if (
        excluded_end is not None
        and tech.metadata.get("one_way") is True
        and placement.node == tech.metadata.get(excluded_end)
    ):
        return []
    return [*sorted(_read_carriers(tech, flags))]


def _read_carriers(tech: ComponentModel, flags: Sequence[str]) -> set[str]:
    carriers: set[str] = set()
    for attribute, value in tech.metadata.items():
        try:
            parsed = parse_attribute_name(attribute)
        except AttributeNameError:
            continue
        labels = dict(parsed.dimensions)
        if parsed.family in flags and set(labels) == {"carriers"} and value is True:
            carriers.add(labels["carriers"])
    return carriers


def _is_storage(placement: _Placement) -> bool:
    include = placement.holder.metadata.get("include_storage")
    if include is None:
        include = placement.tech.metadata.get("include_storage")
    return include is True or placement.tech.metadata.get("base_tech") == "storage"


def _is_transmission(tech: ComponentModel) -> bool:
    return tech.metadata.get("base_tech") == TRANSMISSION


def _is_active(component: ComponentModel) -> bool:
    return component.metadata.get("active") is not False


def _join(items: Sequence[str], conjunction: str) -> str:
    if len(items) < 2:
        return "".join(items)
    return f"{', '.join(items[:-1])} {conjunction} {items[-1]}"
