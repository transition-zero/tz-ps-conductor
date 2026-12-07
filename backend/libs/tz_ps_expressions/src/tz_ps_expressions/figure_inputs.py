"""Which component types a figure reads, so a write that changes none of them keeps the
answer its parent stored."""

from __future__ import annotations

from collections.abc import Set
from dataclasses import dataclass

from tz_ps_models import Figure, NamedModel
from tz_ps_models.errors import ConstraintError
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    ExpressionLookup,
    Quantity,
)
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_expressions._parser import parse_derived_value
from tz_ps_expressions._tree import (
    Expression,
    Negation,
    Number,
    Operation,
    iterate_references,
)

_TYPE_LABEL = "component type"
_STEP = "."


@dataclass(frozen=True)
class ChangedInputs:
    """Each component type a change writes a value of, adds a component to or takes one
    from. A caller that cannot say what it changed names every type it touched, because an
    empty answer keeps every figure."""

    component_types: Set[str]


@dataclass(frozen=True)
class FigureInputs:
    component_types: frozenset[str]

    def is_moved_by(self, changed: ChangedInputs) -> bool:
        return bool(self.component_types & _normalise_component_types(changed.component_types))


def find_figure_inputs(figure: Figure, framework_name: str) -> FigureInputs | None:
    """Each component type ``figure`` reads, or None where its value follows something no
    set of types can bound.

    The answer names a type and not the attributes of it the expression reads, because a
    framework chooses which components a figure counts by attributes the expression never
    names, such as a flag that switches a component off, and may read a written name as
    another attribute it stores. A type stands for every attribute of it, so neither
    hides a change.

    A caller reads this to decide that a change cannot have moved the figure, so the
    answer is None for every figure whose inputs a set of types cannot bound:

    - a result figure, whose value a solve reports rather than the document;
    - a call, which reaches a measure, a built-in or a reduction over the timesteps, so a
      change to the timestep set or to a run's values moves the figure;
    - a step through a reference, as ``Generator.carrier.co2_emissions`` reads the Carrier,
      which a change to that Carrier moves with no change to any Generator;
    - a group key that steps through a reference, which reads a type of its own;
    - a filter, which can match on a type this answer does not name;
    - an attribute the framework declares nowhere, as a derived value's name is;
    - an attribute the framework may hold over time, whose numbers live beside the
      document and which a series change moves;
    - an attribute a solve alone reports, which the document never holds;
    - an expression the parser refuses, which the figure step answers as a refusal;
    - a framework whose own rules read the whole network, which can answer a figure from
      components its expression names nowhere.
    """
    framework = get_framework_or_fallback(framework_name)
    lookup = framework.find_value_lookup(None)
    if figure.is_result_figure or framework.has_whole_network_rules or lookup is None:
        return None
    if figure.group_by is not None and _STEP in figure.group_by:
        return None
    try:
        parsed = parse_derived_value(figure.expression)
    except ConstraintError:
        return None
    types = _list_read_types(parsed, lookup)
    return None if types is None else FigureInputs(types)


def _list_read_types(parsed: Expression, lookup: ExpressionLookup) -> frozenset[str] | None:
    """Each component type the expression reads, or None where it reads what a type cannot
    name."""
    if not _is_arithmetic_over_values(parsed):
        return None
    types: set[str] = set()
    for reference in iterate_references(parsed):
        if not isinstance(reference, Quantity) or reference.filters or reference.step is not None:
            return None
        facts = lookup.find_attribute(reference.component_type, reference.attribute)
        if not _is_read_from_the_document(facts):
            return None
        types.add(_normalise_component_type(reference.component_type))
    return frozenset(types) or None


def _is_read_from_the_document(facts: AttributeFacts | None) -> bool:
    """An input figure reads the version with its results hidden, so a variable attribute
    such as ``p_nom`` answers the number the document holds, as an input attribute does."""
    return (
        facts is not None
        and not facts.is_over_time
        and facts.kind in (AttributeKind.INPUT, AttributeKind.VARIABLE)
    )


def _is_arithmetic_over_values(node: Expression) -> bool:
    """Whether the expression is numbers and quantities under arithmetic alone, which is
    every shape whose inputs one set of types bounds."""
    match node:
        case Number() | Quantity():
            return True
        case Negation(operand=operand):
            return _is_arithmetic_over_values(operand)
        case Operation(left=left, right=right):
            return _is_arithmetic_over_values(left) and _is_arithmetic_over_values(right)
    return False


def _normalise_component_types(component_types: Set[str]) -> frozenset[str]:
    return frozenset(_normalise_component_type(name) for name in component_types)


def _normalise_component_type(name: str) -> str:
    """A network reads a component under any casing of its type, so both sides of the
    comparison take the name the listing matches on. A name the model refuses is compared
    as it stands, because this answer is read on a write path."""
    try:
        return NamedModel.normalise_name(name, _TYPE_LABEL)
    except ValueError:
        return name


__all__ = ["ChangedInputs", "FigureInputs", "find_figure_inputs"]
