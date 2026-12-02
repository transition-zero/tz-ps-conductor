from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from functools import cache

from tz_ps_models import COMPONENTS_PLACEHOLDER, BuiltIn, Framework
from tz_ps_models.expressions import Quantity, Selection

from tz_ps_expressions._functions import find_function
from tz_ps_expressions._parser import parse_derived_value
from tz_ps_expressions._tree import (
    Call,
    Comparison,
    Expression,
    LogicalNot,
    LogicalOperation,
    Negation,
    Number,
    Operation,
)
from tz_ps_expressions.errors import ConstraintCheckError, DivisionByZeroError

SUPPLY = "supply"
REVENUE = "revenue"
OPTIMAL_CAPACITY = "optimal_capacity"
CAPACITY_FACTOR = "capacity_factor"
MARKET_VALUE = "market_value"
_PER_UNIT = "p.u."
_PLACEHOLDER_TYPE = "_components"
"""A type name no framework declares, which ``{components}`` is parsed as."""


@dataclass(frozen=True)
class Formula:
    """A built-in a framework has: its own ``BuiltIn``, or a generic one of the language
    that it qualifies for by declaring the measures that one reads."""

    name: str
    description: str
    unit: str
    formula: str
    component_types: frozenset[str] | None
    """None for a generic built-in, which takes any type and reads only measures, so a
    call with no selection reads every component that holds them."""
    is_energy: bool = False
    is_generic: bool = False
    """Calculated by the core rather than from ``formula``, which gives its shape and what
    it reads: a quotient in the language refuses a zero divisor and counts a component
    with no value as zero, where the generic built-ins answer a gap."""


@dataclass(frozen=True)
class _Generic:
    name: str
    description: str
    formula: str
    reads: tuple[str, ...]


_GENERICS = (
    _Generic(
        CAPACITY_FACTOR,
        "The supply over the horizon as a share of what the optimal capacity could supply.",
        f"sum({SUPPLY}({{components}}), over=time) / "
        f"({OPTIMAL_CAPACITY}({{components}}) * total_timestep_weight())",
        (SUPPLY, OPTIMAL_CAPACITY),
    ),
    _Generic(
        MARKET_VALUE,
        "The average price each component's supply earned, which is revenue over supply.",
        f"sum({REVENUE}({{components}}), over=time) / sum({SUPPLY}({{components}}), over=time)",
        (REVENUE, SUPPLY),
    ),
)


def find_formula(framework: Framework, name: str) -> Formula | None:
    """None for a function of the language or a measure, which a built-in never hides. A
    framework's own built-in hides a generic one of its name."""
    if find_function(name) is not None or framework.find_measure(name) is not None:
        return None
    own = framework.find_built_in(name)
    if own is not None:
        return _build_own(own)
    generic = next((held for held in _GENERICS if held.name == name), None)
    if generic is None:
        return None
    return _build_generic(framework, generic)


def list_formulas(framework: Framework) -> list[Formula]:
    names = {built_in.name for built_in in framework.built_ins} | {
        generic.name for generic in _GENERICS
    }
    found = (find_formula(framework, name) for name in sorted(names))
    return [formula for formula in found if formula is not None]


def _build_own(built_in: BuiltIn) -> Formula:
    return Formula(
        built_in.name,
        built_in.description,
        built_in.unit,
        built_in.formula,
        built_in.component_types,
        built_in.is_energy,
    )


def _build_generic(framework: Framework, generic: _Generic) -> Formula | None:
    read = [framework.find_measure(name) for name in generic.reads]
    if None in read:
        return None
    if generic.name == CAPACITY_FACTOR:
        unit = _PER_UNIT
    else:
        revenue, supply = read
        assert revenue is not None and supply is not None
        unit = f"{framework.money_unit or revenue.unit}/{supply.unit}"
    return Formula(generic.name, generic.description, unit, generic.formula, None, is_generic=True)


def build_expansions(formula: Formula, selection: Selection | None) -> list[Expression]:
    """The formula with the selection in place of each ``{components}``. With no selection,
    one per type of ``component_types``, or, for a generic built-in, one in which each
    measure takes no selection."""
    parsed = _parse(formula.formula)
    if selection is not None or formula.component_types is None:
        return [_build_substituted(parsed, selection)]
    return [
        _build_substituted(parsed, Selection(component_type, (), 0, end=0))
        for component_type in sorted(formula.component_types)
    ]


@cache
def _parse(formula: str) -> Expression:
    return parse_derived_value(formula.replace(COMPONENTS_PLACEHOLDER, _PLACEHOLDER_TYPE))


def _build_substituted(node: Expression, selection: Selection | None) -> Expression:
    match node:
        case Number():
            return node
        case Negation(operand=operand) | LogicalNot(operand=operand):
            return replace(node, operand=_build_substituted(operand, selection))
        case (
            Operation(left=left, right=right)
            | Comparison(left=left, right=right)
            | LogicalOperation(left=left, right=right)
        ):
            return replace(
                node,
                left=_build_substituted(left, selection),
                right=_build_substituted(right, selection),
            )
        case Call(arguments=arguments):
            substituted = (
                _build_substituted(argument, selection)
                for argument in arguments
                if selection is not None or not _is_placeholder(argument)
            )
            return replace(node, arguments=tuple(substituted))
        case Quantity() | Selection() if node.component_type == _PLACEHOLDER_TYPE:
            assert selection is not None, "a formula that reads attributes names its types"
            return replace(
                node,
                component_type=selection.component_type,
                filters=(*selection.filters, *node.filters),
            )
    return node


def _is_placeholder(node: Expression) -> bool:
    return isinstance(node, Selection) and node.component_type == _PLACEHOLDER_TYPE


@contextmanager
def locate_in_call(call: Call) -> Iterator[None]:
    """A refusal inside a built-in's formula is marked on the call that names it, since
    the text the user wrote holds no formula."""
    try:
        yield
    except ConstraintCheckError as raised:
        raise ConstraintCheckError(raised.message, call.position, call.end) from raised
    except DivisionByZeroError as raised:
        raise DivisionByZeroError(call.position, call.end) from raised
