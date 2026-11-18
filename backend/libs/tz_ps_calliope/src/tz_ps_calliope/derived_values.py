"""What a derived value reads of Calliope's registry and of one network, and its check.

A Calliope output over a dimension other than nodes, techs and timesteps, such as
``flow_out`` over carriers or ``cost`` over costs, is held once for each label, in an
attribute whose name holds the label, as is an input written that way, such as
``cost_flow_cap[costs=monetary]``; a derived value has no dimension to hold it in, so the
check refuses such an attribute.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from functools import cache
from typing import Final

from tz_ps_expressions import (
    AttributeFacts,
    ConstraintCheckError,
    ConstraintSyntaxError,
    Expression,
    Filter,
    FilterOperator,
    Quantity,
    Selection,
    build_derived_shape,
    iterate_references,
    parse_derived_value,
)
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    ConstraintProblem,
    DerivedValue,
    NetworkModel,
    ProblemSeverity,
)
from tz_ps_models.parameter import ParameterType, ReferenceKind, SeriesSupport

from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_calliope.attribute_names import (
    AttributeNameError,
    parse_attribute_name,
    sort_dimensions,
)
from tz_ps_calliope.component_types import NODE, TECH, TECH_NODE, build_component_types
from tz_ps_calliope.constraints import NAME_KEY, is_admitted, is_transmission
from tz_ps_calliope.registry import EntryKind, load_registry

_TECHS: Final = "techs"
_NODES: Final = "nodes"
_PLACEMENT_DIMENSIONS: Final = frozenset({_NODES, _TECHS, "timesteps"})
_FILTER_KEYS: Final[Mapping[str, tuple[str, ...]]] = {
    TECH_NODE: (NAME_KEY, _TECHS, _NODES),
    TECH: (NAME_KEY, _TECHS, _NODES),
    NODE: (NAME_KEY, _NODES),
}
_COMPARISONS: Final = frozenset(
    {
        FilterOperator.LESS,
        FilterOperator.LESS_EQUAL,
        FilterOperator.GREATER,
        FilterOperator.GREATER_EQUAL,
    }
)

_Finding = tuple[str, int, int, ProblemSeverity]
"""A message, the position and end it marks, and its severity."""


@cache
def _list_component_types() -> Mapping[str, ComponentType]:
    return {declared.name: declared for declared in build_component_types(load_registry())}


def _find_target(parameter_type: ParameterType) -> str | None:
    references = parameter_type.references
    if (
        references is None
        or references.kind is not ReferenceKind.COMPONENT
        or len(references.component_types) != 1
    ):
        return None
    return references.component_types[0]


class ValueLookup:
    """A ``tz_ps_expressions.ValueLookup`` over a Calliope network: each component's
    ``techs`` and ``nodes`` are where Conductor places it, as Calliope's results are."""

    def __init__(self, network: NetworkModel) -> None:
        self._by_type: defaultdict[str, dict[str, ComponentModel]] = defaultdict(dict)
        for component in network.components:
            self._by_type[component.component_type][component.name] = component

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        declared = _list_component_types().get(component_type)
        if declared is None:
            return None
        parameter_type = declared.find_parameter_type(attribute)
        if parameter_type is None:
            return None
        return AttributeFacts(
            parameter_type.kind,
            parameter_type.series_support is not SeriesSupport.NONE,
            _find_target(parameter_type),
        )

    def has_network(self) -> bool:
        return True

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return sorted(
            name
            for name, component in self._by_type[quantity.component_type].items()
            if component.metadata.get("active") is not False
            and all(
                any(is_admitted(label, wanted) for label in self._list_labels(component, wanted))
                for wanted in quantity.filters
            )
        )

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        """A TechNode's value, else its Tech's, as Calliope inherits it; else the
        registry's default."""
        component = self._by_type[component_type].get(name)
        if component is None:
            return None
        held = _read_held(component, attribute)
        if held is None and component_type == TECH_NODE:
            tech = self._by_type[TECH].get(str(component.metadata.get("tech")))
            held = None if tech is None else _read_held(tech, attribute)
        if held is not None:
            return held
        entry = load_registry().entries.get(attribute)
        return None if entry is None or entry.kind is not EntryKind.PARAMETER else entry.default

    def _list_labels(self, component: ComponentModel, wanted: Filter) -> list[str | None]:
        """A transmission tech stands at both ends of its link, so either node admits it."""
        if wanted.key == NAME_KEY:
            return [component.name]
        if component.component_type == TECH_NODE:
            field = "tech" if wanted.key == _TECHS else "node"
            return [_as_label(component.metadata.get(field))]
        if component.component_type == TECH:
            if wanted.key == _TECHS:
                return [component.name]
            if not is_transmission(component):
                return [None]
            return [_as_label(component.metadata.get(end)) for end in ("link_from", "link_to")]
        return [component.name]


def _read_held(component: ComponentModel, attribute: str) -> object:
    found = component.find_value(attribute)
    if found is not None:
        return found
    return component.metadata.get(attribute)


def _as_label(value: object) -> str | None:
    return None if value is None else str(value)


def list_derived_problems(
    network: NetworkModel, derived_values: Sequence[DerivedValue]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, held in enumerate(derived_values):
        try:
            expression = parse_derived_value(held.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(index, held.name, refusal.message, refusal.position, refusal.end)
            )
            continue
        problems += [
            ConstraintProblem(index, held.name, message, position, end, severity)
            for message, position, end, severity in _list_form_problems(network, expression)
        ]
    return problems


def _list_form_problems(network: NetworkModel, expression: Expression) -> list[_Finding]:
    """Errors in names and filters first; then the first kind or shape refusal; then the
    selections that match nothing."""
    references = list(iterate_references(expression))
    errors = [error for found in references for error in _list_name_errors(network, found)]
    if errors:
        return errors
    lookup = ValueLookup(network)
    try:
        build_derived_shape(expression, lookup, FRAMEWORK_NAME)
    except ConstraintCheckError as refusal:
        return [(refusal.message, refusal.position, refusal.end, ProblemSeverity.ERROR)]
    return [
        (
            _build_unmatched_message(lookup, found),
            found.position,
            found.end,
            ProblemSeverity.WARNING,
        )
        for found in references
        if not lookup.list_matches(found)
    ]


def _list_name_errors(network: NetworkModel, found: Quantity | Selection) -> list[_Finding]:
    if found.component_type not in _list_component_types():
        message = f"Calliope has no component type `{found.component_type}`."
        return [(message, found.position, found.component_type_end, ProblemSeverity.ERROR)]
    errors = [error for wanted in found.filters for error in _list_filter_errors(found, wanted)]
    if isinstance(found, Quantity):
        errors += _list_labelled_errors(network, found)
    return errors


def _list_filter_errors(found: Quantity | Selection, wanted: Filter) -> list[_Finding]:
    keys = _FILTER_KEYS.get(found.component_type, (NAME_KEY,))
    if wanted.key not in keys or wanted.step is not None:
        taken = ", ".join(f"`{key}`" for key in keys)
        message = (
            f"A derived value can filter {found.component_type} by {taken} only, "
            f"not by `{wanted.key}`."
        )
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    if wanted.operator in _COMPARISONS:
        message = f"`{wanted.key}` is text, so it can't be compared with `{wanted.operator}`."
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    return []


def _list_labelled_errors(network: NetworkModel, found: Quantity) -> list[_Finding]:
    entry = load_registry().entries.get(found.attribute)
    if entry is None or entry.kind in (EntryKind.LOOKUP, EntryKind.SETTING):
        return []
    if entry.kind is EntryKind.PARAMETER:
        labelled = _list_held_dimensions(network, found)
    else:
        labelled = [
            dimension for dimension in entry.foreach if dimension not in _PLACEMENT_DIMENSIONS
        ]
    if not labelled:
        return []
    message = (
        f"`{found.component_type}.{found.attribute}` is held for each of its "
        f"{' and '.join(labelled)}, which a derived value can't read yet."
    )
    return [(message, found.attribute_position, found.attribute_end, ProblemSeverity.ERROR)]


def _list_held_dimensions(network: NetworkModel, found: Quantity) -> list[str]:
    """The registry gives an input no dimensions, so they are read off the names the
    network holds it under, a TechNode's with its Tech's, which it inherits."""
    types = {found.component_type}
    if found.component_type == TECH_NODE:
        types.add(TECH)
    held: set[str] = set()
    for component in network.components:
        if component.component_type not in types:
            continue
        for attribute in component.list_attribute_names():
            try:
                parsed = parse_attribute_name(attribute)
            except AttributeNameError:
                continue
            if parsed.family == found.attribute:
                held |= parsed.dimension_names - _PLACEMENT_DIMENSIONS
    return sort_dimensions(held)


def _build_unmatched_message(lookup: ValueLookup, found: Quantity | Selection) -> str:
    if not lookup.list_matches(Selection(found.component_type, (), found.position, end=found.end)):
        return f"The network holds no {found.component_type}."
    return f"No {found.component_type} matches all of these filters."
