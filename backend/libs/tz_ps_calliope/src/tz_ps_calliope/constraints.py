from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from fnmatch import fnmatchcase
from functools import cache
from typing import Final

from tz_ps_expressions import (
    AttributeFacts,
    AttributeKind,
    ConstraintCheckError,
    ConstraintSyntaxError,
    Filter,
    FilterOperator,
    ParsedConstraint,
    Quantity,
    Selection,
    build_constraint_shape,
    iterate_references,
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
NAME_KEY: Final = "name"
CELL_DIMENSIONS: Final = ("nodes", "techs", "carriers")
"""A cell's labels other than its timestep, in the order Calliope's variables hold them."""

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
MEASURE_KEYS: Final = {"nodes": ("node",), "techs": ("tech", NAME_KEY)}
"""A TechNode's own node and tech; a transmission tech's measures are on its Tech, which is
its own tech and has no one node. No run value holds a carrier, so ``carriers`` is not one."""
_COMPARISONS: Final = frozenset(
    {
        FilterOperator.LESS,
        FilterOperator.LESS_EQUAL,
        FilterOperator.GREATER,
        FilterOperator.GREATER_EQUAL,
    }
)
_NEGATIONS: Final = frozenset({FilterOperator.NOT_EQUAL, FilterOperator.NOT_IN})


class QuantityKind(StrEnum):
    INVESTMENT = "investment"
    """One decision variable per entry."""
    DISPATCH = "dispatch"
    """One decision variable per entry and timestep."""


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
        if dimension == NAME_KEY:
            return self.component
        return dict(self.labels).get(dimension)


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
            filter_keys=(NAME_KEY, *definition.dimensions),
        )
        for holder in HOLDER_TYPES
        for definition in build_vocabulary().values()
        if definition.name in _HOLDER_QUANTITIES[holder]
    )
    filter_keys = dict.fromkeys(key for quantity in quantities for key in quantity.filter_keys)
    return ConstraintVocabulary(quantities=quantities, filter_keys=tuple(filter_keys))


def find_quantity_definition(name: str) -> QuantityDefinition | None:
    return build_vocabulary().get(name)


def find_held_definition(component_type: str, attribute: str) -> QuantityDefinition | None:
    if component_type not in HOLDER_TYPES:
        return None
    return find_quantity_definition(attribute)


class ConstraintLookup:
    """What the checker and the solve read of Calliope's vocabulary and of one network: each
    quantity's entries, a cell per tech, node and carrier the variable covers."""

    def __init__(self, network: NetworkModel) -> None:
        self._network = network
        self._entries: dict[str, list[VariableEntry]] = {}

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        definition = find_held_definition(component_type, attribute)
        if definition is not None:
            return AttributeFacts(AttributeKind.VARIABLE, definition.kind is QuantityKind.DISPATCH)
        if component_type in HOLDER_TYPES and attribute in (NAME_KEY, *CELL_DIMENSIONS):
            return AttributeFacts(AttributeKind.INPUT, is_over_time=False)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        if not isinstance(quantity, Quantity):
            return []
        definition = find_held_definition(quantity.component_type, quantity.attribute)
        if definition is None:
            return []
        return sorted({entry.component for entry in self.list_matched_entries(quantity)})

    def list_matched_entries(self, quantity: Quantity) -> list[VariableEntry]:
        """The quantity's entries that every filter admits, in the order the network places
        its techs."""
        definition = find_held_definition(quantity.component_type, quantity.attribute)
        if definition is None:
            return []
        return [
            entry
            for entry in self.list_held_entries(quantity.component_type, definition)
            if all(is_admitted(entry.find_label(wanted.key), wanted) for wanted in quantity.filters)
        ]

    def list_held_entries(
        self, component_type: str, definition: QuantityDefinition
    ) -> list[VariableEntry]:
        if definition.name not in self._entries:
            self._entries[definition.name] = list_variable_entries(self._network, definition)
        return [
            entry
            for entry in self._entries[definition.name]
            if entry.component_type == component_type
        ]


def is_admitted(label: str | None, wanted: Filter) -> bool:
    """A label compares as text; the check refuses ``<``, ``<=``, ``>`` and ``>=`` on one."""
    if wanted.operator is FilterOperator.LIKE:
        return label is not None and fnmatchcase(label.lower(), wanted.values[0].lower())
    found = label is not None and label in wanted.values
    return not found if wanted.operator in _NEGATIONS else found


def list_variable_entries(
    network: NetworkModel, definition: QuantityDefinition
) -> list[VariableEntry]:
    """The indexes Calliope gives the variable on this network, read from how Conductor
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


def list_constraint_problems(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(
                    index, constraint.name, refusal.message, refusal.position, refusal.end
                )
            )
            continue
        problems += [
            ConstraintProblem(index, constraint.name, message, position, end, severity)
            for message, position, end, severity in list_form_problems(network, parsed)
        ]
    return problems


def count_quantity_matches(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[QuantityMatchCount]:
    """A quantity's variables are the components holding at least one entry it matches.
    Calliope has no constant quantity. Nothing for a constraint with an error."""
    counts: list[QuantityMatchCount] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError:
            continue
        if any(
            severity is ProblemSeverity.ERROR
            for *_, severity in list_form_problems(network, parsed)
        ):
            continue
        lookup = ConstraintLookup(network)
        counts += [
            QuantityMatchCount(
                index,
                constraint.name,
                found.name,
                found.position,
                len(lookup.list_matches(found)),
                0,
            )
            for found in iterate_references(parsed)
            if isinstance(found, Quantity)
        ]
    return counts


_Finding = tuple[str, int, int, ProblemSeverity]
"""A message, the position and end it marks, and its severity."""


def list_form_problems(network: NetworkModel, parsed: ParsedConstraint) -> list[_Finding]:
    """Errors in names and filters first; then the first kind or shape refusal; then the
    selections that match nothing."""
    references = list(iterate_references(parsed))
    errors = [error for found in references for error in _list_name_errors(found)]
    if errors:
        return errors
    lookup = ConstraintLookup(network)
    try:
        build_constraint_shape(parsed, lookup)
    except ConstraintCheckError as refusal:
        return [(refusal.message, refusal.position, refusal.end, ProblemSeverity.ERROR)]
    return [
        finding
        for found in references
        if isinstance(found, Quantity)
        for finding in _list_unmatched(lookup, found)
    ]


def _list_name_errors(found: Quantity | Selection) -> list[_Finding]:
    if found.component_type not in HOLDER_TYPES:
        holders = _join([f"`{holder}`" for holder in HOLDER_TYPES], "or")
        message = f"Calliope has no quantity on `{found.component_type}`. Use {holders}."
        return [(message, found.position, found.component_type_end, ProblemSeverity.ERROR)]
    if not isinstance(found, Quantity):
        return []
    if found.step_position is not None and found.step_end is not None:
        message = "A Calliope constraint can't follow a reference."
        return [(message, found.step_position, found.step_end, ProblemSeverity.ERROR)]
    definition = find_quantity_definition(found.attribute)
    if definition is None:
        offered = _join([f"`{name}`" for name in build_vocabulary()], "or")
        message = f"Calliope has no quantity `{found.attribute}`. Use {offered}."
        return [(message, found.attribute_position, found.attribute_end, ProblemSeverity.ERROR)]
    return [error for wanted in found.filters for error in _list_filter_errors(definition, wanted)]


def _list_filter_errors(definition: QuantityDefinition, wanted: Filter) -> list[_Finding]:
    keys = (NAME_KEY, *definition.dimensions)
    if wanted.key not in keys or wanted.step is not None:
        taken = _join([f"`{key}`" for key in keys], "or")
        message = f"`{definition.name}` cannot be filtered by `{wanted.key}`. Use {taken}."
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    if wanted.operator in _COMPARISONS:
        message = f"`{wanted.key}` is text, so it can't be compared with `{wanted.operator}`."
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    return []


def _list_unmatched(lookup: ConstraintLookup, quantity: Quantity) -> list[_Finding]:
    definition = find_held_definition(quantity.component_type, quantity.attribute)
    if definition is None:
        return []
    entries = lookup.list_held_entries(quantity.component_type, definition)
    warnings: list[_Finding] = []
    for wanted in quantity.filters:
        if wanted.operator not in (FilterOperator.EQUAL, FilterOperator.IN):
            continue
        held = {entry.find_label(wanted.key) for entry in entries}
        singular = _SINGULAR.get(wanted.key, wanted.key)
        warnings += [
            (
                f"`{definition.name}` covers no {singular} `{value}`.",
                wanted.position,
                wanted.end,
                ProblemSeverity.WARNING,
            )
            for value in wanted.values
            if value not in held
        ]
    if warnings or lookup.list_matched_entries(quantity):
        return warnings
    if not entries:
        message = f"The network holds nothing `{definition.name}` covers."
    else:
        message = f"`{definition.name}` covers nothing that matches all of these filters."
    return [(message, quantity.position, quantity.end, ProblemSeverity.WARNING)]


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
            and not is_transmission(tech)
            and node in nodes
            and _is_active(tech_node)
        ):
            yield _Placement(tech_node.name, tech, node, tech_node)
    for tech in techs.values():
        if is_transmission(tech):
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
    return [*sorted(read_carriers(tech, flags))]


def read_carriers(tech: ComponentModel, flags: Iterable[str]) -> set[str]:
    """The carriers ``tech`` sets any of ``flags`` true for, as ``carrier_out[carriers=x]``."""
    wanted = set(flags)
    carriers: set[str] = set()
    for attribute, value in tech.metadata.items():
        try:
            parsed = parse_attribute_name(attribute)
        except AttributeNameError:
            continue
        labels = dict(parsed.dimensions)
        if parsed.family in wanted and set(labels) == {"carriers"} and value is True:
            carriers.add(labels["carriers"])
    return carriers


def _is_storage(placement: _Placement) -> bool:
    include = placement.holder.metadata.get("include_storage")
    if include is None:
        include = placement.tech.metadata.get("include_storage")
    return include is True or placement.tech.metadata.get("base_tech") == "storage"


def is_transmission(tech: ComponentModel) -> bool:
    return tech.metadata.get("base_tech") == TRANSMISSION


def _is_active(component: ComponentModel) -> bool:
    return component.metadata.get("active") is not False


def _join(items: Sequence[str], conjunction: str) -> str:
    if len(items) < 2:
        return "".join(items)
    return f"{', '.join(items[:-1])} {conjunction} {items[-1]}"
