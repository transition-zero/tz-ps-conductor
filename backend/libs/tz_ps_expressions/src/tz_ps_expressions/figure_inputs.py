"""Which component types a figure reads, so a write that changes none of them keeps the
answer its parent stored."""

from __future__ import annotations

from collections.abc import Set
from dataclasses import dataclass

from tz_ps_models import Figure, NamedModel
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

REFUSALS = (ValueError, RuntimeError)
"""What a figure declaration no pass can read raises: the parser's own refusals are
ValueError, and a tree too deep for the stack is a RecursionError, which is a RuntimeError.
The figure step refuses this family too, and builds its own from this one, so a declaration
that loses its figure there can never fail a write that reads this answer."""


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
    set of types can bound. A caller reads this to decide that a change cannot have moved
    the figure.

    The answer names a type and not the attributes of it the expression reads, because a
    framework chooses which components a figure counts by attributes the expression never
    names, such as a flag that switches a component off, and may read a written name as
    another attribute it stores. A type stands for every attribute of it, so neither hides
    a change.

    The design document lists each shape this refuses and why.

    ``list_figure_component_types`` is not this answer: it names the types a client draws
    a tile from, which a figure refused here still has.

    Err towards the refusal: a refused figure is worked out again, which is correct and
    slower, while a wrongly bounded figure serves a wrong number for ever.
    """
    framework = get_framework_or_fallback(framework_name)
    if figure.is_result_figure or framework.has_whole_network_rules:
        return None
    try:
        # One guard over every call the framework and the parser make: the figure step
        # guards the build of its own lookup and the parse, and a tree the parser builds can
        # still be too deep to walk. A figure that step refuses must not fail the write that
        # carries nothing for it.
        lookup = framework.find_value_lookup(None)
        if lookup is None:
            return None
        types = _find_read_types(parse_derived_value(figure.expression), figure, lookup)
    except REFUSALS:
        return None
    return None if types is None else FigureInputs(types)


def _find_read_types(
    parsed: Expression, figure: Figure, lookup: ExpressionLookup
) -> frozenset[str] | None:
    """Each component type the expression reads, or None where it reads what a type cannot
    name."""
    if not _is_arithmetic_over_values(parsed):
        return None
    types: set[str] = set()
    for reference in iterate_references(parsed):
        if not isinstance(reference, Quantity) or reference.filters or reference.step is not None:
            return None
        if not _is_held_of(reference.component_type, reference.attribute, lookup):
            return None
        if figure.group_by is not None and not _is_held_of(
            reference.component_type, figure.group_by, lookup
        ):
            return None
        types.add(_normalise_component_type(reference.component_type))
    return frozenset(types) or None


def _is_held_of(component_type: str, attribute: str, lookup: ExpressionLookup) -> bool:
    return _is_read_from_the_document(lookup.find_attribute(component_type, attribute))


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


__all__ = ["REFUSALS", "ChangedInputs", "FigureInputs", "find_figure_inputs"]
