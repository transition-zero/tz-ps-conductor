"""Which component attributes a figure reads, so a write that changes none of them keeps
the answer its parent stored."""

from __future__ import annotations

from collections.abc import Set
from dataclasses import dataclass

from tz_ps_models import Figure
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Quantity
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_expressions._parser import parse_derived_value
from tz_ps_expressions._tree import (
    Expression,
    Negation,
    Number,
    Operation,
    iterate_references,
)


@dataclass(frozen=True)
class ChangedInputs:
    """What a change does to the components a figure reads. A caller that cannot say what
    it changed names everything it touched, because an empty answer keeps every figure."""

    attributes: Set[tuple[str, str]]
    """Each component type and attribute the change writes another value to, on at least
    one component of that type."""

    component_types: Set[str]
    """Each component type the change adds a component to or takes one from. A rename is
    both."""


@dataclass(frozen=True)
class FigureInputs:
    """Each component type and attribute one figure's value follows."""

    attributes: frozenset[tuple[str, str]]

    def is_moved_by(self, changed: ChangedInputs) -> bool:
        return bool(self.attributes & changed.attributes) or bool(
            self._component_types & changed.component_types
        )

    @property
    def _component_types(self) -> frozenset[str]:
        return frozenset(component_type for component_type, _ in self.attributes)


def find_figure_inputs(figure: Figure, framework_name: str) -> FigureInputs | None:
    """Each component type and attribute ``figure`` reads, or None where its value follows
    something no such pair names.

    A caller reads this to decide that a change cannot have moved the figure, so the
    answer is None for every figure whose inputs a set of pairs cannot bound:

    - a result figure, whose value a solve reports rather than the document;
    - a call, which reaches a measure, a built-in or a reduction over the timesteps, so a
      change to the timestep set or to a run's values moves the figure;
    - a step through a reference, as ``Generator.carrier.co2_emissions`` reads the Carrier,
      which a change to that Carrier moves with no change to any Generator;
    - a filter, which matches on an attribute no pair here names;
    - an attribute the framework declares nowhere, as a derived value's name is;
    - an attribute the framework may hold over time, whose numbers live beside the
      document and which a series change moves;
    - an attribute a solve alone reports, which the document never holds;
    - a framework whose own rules read the whole network, which can answer a figure from
      components its expression names nowhere.

    A grouped figure reads its ``group_by`` attribute as well. The group a row falls in is
    the reading component's own value for that attribute, such as the ``carrier`` the
    Generator names, so a change that moves a row between groups changes that attribute of
    that component and this answer holds it.
    """
    framework = get_framework_or_fallback(framework_name)
    lookup = framework.find_value_lookup(None)
    if figure.is_result_figure or framework.has_whole_network_rules or lookup is None:
        return None
    attributes = _list_read_attributes(parse_derived_value(figure.expression), figure)
    if attributes is None:
        return None
    if any(not _is_read_from_the_document(lookup.find_attribute(*pair)) for pair in attributes):
        return None
    return FigureInputs(frozenset(attributes))


def _list_read_attributes(parsed: Expression, figure: Figure) -> set[tuple[str, str]] | None:
    """Each component type and attribute the expression reads, or None where it reads what
    a pair cannot name."""
    if not _reads_values_alone(parsed):
        return None
    attributes: set[tuple[str, str]] = set()
    for reference in iterate_references(parsed):
        if not isinstance(reference, Quantity) or reference.filters or reference.step is not None:
            return None
        attributes.add((reference.component_type, reference.attribute))
        if figure.group_by is not None:
            attributes.add((reference.component_type, figure.group_by))
    return attributes or None


def _is_read_from_the_document(facts: AttributeFacts | None) -> bool:
    """An input figure reads the version with its results hidden, so a variable attribute
    such as ``p_nom`` answers the number the document holds, as an input attribute does."""
    return (
        facts is not None
        and not facts.is_over_time
        and facts.kind in (AttributeKind.INPUT, AttributeKind.VARIABLE)
    )


def _reads_values_alone(node: Expression) -> bool:
    """Whether the expression is numbers and quantities under arithmetic alone, which is
    every shape whose inputs one set of pairs bounds."""
    match node:
        case Number() | Quantity():
            return True
        case Negation(operand=operand):
            return _reads_values_alone(operand)
        case Operation(left=left, right=right):
            return _reads_values_alone(left) and _reads_values_alone(right)
    return False


__all__ = ["ChangedInputs", "FigureInputs", "find_figure_inputs"]
