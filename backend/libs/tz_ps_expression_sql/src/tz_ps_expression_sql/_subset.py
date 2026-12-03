"""Which parsed expressions one streaming aggregate can answer, and what stops the rest."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_expressions import (
    Call,
    Comparison,
    Condition,
    Expression,
    LogicalNot,
    LogicalOperation,
    Negation,
    Number,
    Operation,
    find_declared,
    is_measure,
    list_built_in_expansions,
)
from tz_ps_models import Framework
from tz_ps_models.expressions import Quantity, Selection

REDUCTIONS = frozenset({"sum", "mean", "max", "min"})
"""The reductions that answer one number over both axes."""

_NESTED_FUNCTIONS = frozenset({"where", "abs"})
"""A function whose own arithmetic one aggregate emits, so only its arguments decide."""

INNER_REDUCTIONS = REDUCTIONS | frozenset({"count"})
"""A reduction written inside the formula, which answers after its own cells are
reduced over the axis it names."""

_WHERE = "where"

_RUN_LEVEL = frozenset({"objective", "total_timestep_weight"})
"""A function that answers one number of the whole version, which a plan reads before the
statement runs."""

_WHERE_ARGUMENTS = 2

_MEAN = "mean"

_COUNTING = frozenset({_MEAN, "count"})
"""A reduction that reads a condition as 1 where it holds and 0 where it does not, which
is how a share of hours is written."""

_OPEX = "opex"
"""A mean of opex charges each start-up and shut-down once, however many hours its
snapshot stands for, so the engine divides that part of the value by the number of
snapshots instead of by the weighting. One aggregate does not carry that part."""

_NOT_YET = "which one aggregate does not do yet"


@dataclass(frozen=True)
class UnsupportedPart:
    """Why one aggregate cannot answer a formula, and where in the formula's text the
    reason sits."""

    reason: str
    position: int
    end: int


def find_unsupported_part(expression: Expression, framework: Framework) -> UnsupportedPart | None:
    """The first part of ``expression`` that one aggregate cannot answer, or None where it
    answers the whole formula as one number.

    A mean counts a condition as 1 where it holds and 0 where it does not, which is how a
    share of hours is written, so a mean takes a condition where no other reduction does.

    This reads the formula's shape alone. A plan also refuses what only the network says,
    such as a step through a reference that varies over time.
    """
    if not isinstance(expression, Call) or expression.function not in REDUCTIONS:
        return _build_part(
            "a formula answers one number only as sum, mean, max or min of the whole of it",
            expression,
        )
    if expression.over is not None:
        return _build_part(
            f"a {expression.function} over {expression.over} answers more than one number",
            expression,
        )
    if not expression.arguments:
        return _build_part(
            f"a {expression.function} with no argument has no value to answer", expression
        )
    refusal = _find_once_charged_measure(expression)
    if refusal is not None:
        return refusal
    held = expression.arguments[0]
    if expression.function in _COUNTING and isinstance(
        held, Comparison | LogicalOperation | LogicalNot
    ):
        return _find_unsupported_condition(held, framework)
    return _find_unsupported_operand(held, framework)


def find_unsupported_value_part(
    expression: Expression, framework: Framework
) -> UnsupportedPart | None:
    """The first part of ``expression`` that one aggregate cannot answer as a value for
    each component and each timestep, or None where it answers the whole of it.

    This is the shape a query reduces itself, by grouping the components and reducing over
    time. ``find_unsupported_part`` answers the other shape, where the formula states its
    own reduction. A condition stands as a value here, counting 1 where it holds and 0
    where it does not, as the engine counts one.
    """
    if isinstance(expression, Comparison | LogicalOperation | LogicalNot):
        return _find_unsupported_condition(expression, framework)
    return _find_unsupported_operand(expression, framework)


def _find_once_charged_measure(root: Call) -> UnsupportedPart | None:
    """A mean of ``opex`` divides the start-up and shut-down part by the snapshot count and
    the rest by the weighting, which one aggregate does not carry.

    Only the value a mean reads carries that part. A condition answers 1 or 0, and a
    ``where`` reads its condition for which cells to keep and nothing else, so ``opex``
    inside either one reaches the mean as neither a cost nor a count.
    """
    if root.function != _MEAN:
        return None
    return _find_once_charged_value(root.arguments[0])


def _find_once_charged_value(node: Expression) -> UnsupportedPart | None:
    """The walk follows the value a mean reads and stops at a condition, which answers 1
    or 0 and carries no cost. A scan of every call under the node would read a condition
    too, and refuse a formula whose mean the aggregate answers."""
    match node:
        case Negation(operand=operand):
            return _find_once_charged_value(operand)
        case Operation():
            return _find_once_charged_value(node.left) or _find_once_charged_value(node.right)
        case Call():
            return _find_once_charged_call(node)
        case _:
            return None


def _find_once_charged_call(node: Call) -> UnsupportedPart | None:
    if node.function == _OPEX:
        return _build_part(f"a mean of {_OPEX}, which charges a start-up once, {_NOT_YET}", node)
    read = node.arguments[1:_WHERE_ARGUMENTS] if node.function == _WHERE else node.arguments
    return next((found for found in map(_find_once_charged_value, read) if found is not None), None)


def _find_unsupported_operand(node: Expression, framework: Framework) -> UnsupportedPart | None:
    match node:
        case Number():
            return None
        case Quantity() | Selection():
            return _find_unsupported_reference(node)
        case Negation(operand=operand):
            return _find_unsupported_operand(operand, framework)
        case Operation():
            return _find_unsupported_operand(node.left, framework) or _find_unsupported_operand(
                node.right, framework
            )
        case Call():
            return _find_unsupported_call(node, framework)
        case Comparison() | LogicalOperation() | LogicalNot():
            return _build_part(
                f"a condition counted as a value, as a mean counts one, {_NOT_YET}", node
            )


def _find_unsupported_reference(node: Quantity | Selection) -> UnsupportedPart | None:
    """A reference naming one component is compiled: the plan reads its value and every
    component of the answer shares that one value, as the engine does."""
    if isinstance(node, Selection):
        return _build_part("a selection answers a value only inside a measure", node)
    return None


def _find_unsupported_selection(node: Call) -> UnsupportedPart | None:
    """A measure's one argument is a selection, which answers a value there and nowhere
    else. A measure with no selection reads every component that holds it, which the plan
    asks the version for."""
    selection = next(iter(node.arguments), None)
    if selection is None:
        return None
    if not isinstance(selection, Selection):
        return _build_part("a measure reads a selection of components", selection)
    return None


def _find_unsupported_call(node: Call, framework: Framework) -> UnsupportedPart | None:
    if node.function in _RUN_LEVEL:
        return None
    if is_measure(framework, node.function):
        return _find_unsupported_selection(node)
    if node.function == _WHERE:
        return _find_unsupported_where(node, framework)
    if node.function in INNER_REDUCTIONS:
        return _find_unsupported_inner_reduction(node, framework)
    if node.function in _NESTED_FUNCTIONS:
        return _find_unsupported_argument(node, framework)
    if _is_built_in(framework, node.function):
        return _find_unsupported_built_in(node, framework)
    return _build_part(f"{node.function} is not compiled yet", node)


def _find_unsupported_inner_reduction(node: Call, framework: Framework) -> UnsupportedPart | None:
    """A reduction written inside the formula reads cells of its own, so what stops it is
    what stops the value it reduces. A mean counts a condition as 1 where it holds, as the
    outermost reduction does."""
    if not node.arguments:
        return _build_part(f"a {node.function} with no argument has no value to answer", node)
    refusal = _find_once_charged_measure(node)
    if refusal is not None:
        return refusal
    held = node.arguments[0]
    if node.function in _COUNTING and isinstance(held, Comparison | LogicalOperation | LogicalNot):
        return _find_unsupported_condition(held, framework)
    return _find_unsupported_operand(held, framework)


def _find_unsupported_built_in(node: Call, framework: Framework) -> UnsupportedPart | None:
    """A built-in is worked out from other values, so what stops it is what stops its own
    formula. The refusal is marked on the call, because the text the user wrote holds no
    formula.

    A generic built-in is worked out by the core rather than from its formula, but the
    formula still gives the shape and the measures it reads, which is what stops it.
    """
    expansions = list_built_in_expansions(framework, node)
    if len(expansions) != 1:
        return _build_part(
            f"{node.function} with no selection reads {len(expansions)} component types, "
            f"{_NOT_YET}",
            node,
        )
    found = _find_unsupported_operand(expansions[0], framework)
    return None if found is None else _build_part(found.reason, node)


def _find_unsupported_where(node: Call, framework: Framework) -> UnsupportedPart | None:
    condition = node.arguments[0]
    if not isinstance(condition, Comparison | LogicalOperation | LogicalNot):
        return _build_part("the first value of a where must be a condition", condition)
    refusal = _find_unsupported_condition(condition, framework)
    for value in node.arguments[1:]:
        refusal = refusal or _find_unsupported_operand(value, framework)
    if refusal is not None or len(node.arguments) == _WHERE_ARGUMENTS:
        return refusal
    return next(
        (found for found in map(_find_nested_where, node.arguments[1:]) if found is not None), None
    )


def _find_nested_where(node: Expression) -> UnsupportedPart | None:
    """A ``where`` with no otherwise value takes its cell away from the whole formula,
    which is wrong inside a branch the formula still answers a value for."""
    match node:
        case Negation(operand=operand):
            return _find_nested_where(operand)
        case Operation():
            return _find_nested_where(node.left) or _find_nested_where(node.right)
        case Call() if node.function == _WHERE:
            return _build_part(f"a where inside the values of another where, {_NOT_YET}", node)
        case Call(arguments=arguments):
            return next(
                (found for found in map(_find_nested_where, arguments) if found is not None), None
            )
        case _:
            return None


def _find_unsupported_condition(node: Condition, framework: Framework) -> UnsupportedPart | None:
    if isinstance(node, Comparison):
        return _find_unsupported_operand(node.left, framework) or _find_unsupported_operand(
            node.right, framework
        )
    if isinstance(node, LogicalNot):
        return _find_unsupported_joined(node.operand, framework)
    return _find_unsupported_joined(node.left, framework) or _find_unsupported_joined(
        node.right, framework
    )


def _find_unsupported_joined(node: Expression, framework: Framework) -> UnsupportedPart | None:
    """``and``, ``or`` and ``not`` join conditions here, never a bare number, so the SQL
    stays boolean and never has to read a number as true or false."""
    if not isinstance(node, Comparison | LogicalOperation | LogicalNot):
        return _build_part(f"and, or and not join conditions alone, {_NOT_YET}", node)
    return _find_unsupported_condition(node, framework)


def _is_built_in(framework: Framework, function: str) -> bool:
    """A built-in is declared but is not a measure: the framework works it out from the
    measures it reads."""
    return find_declared(framework, function) is not None and not is_measure(framework, function)


def _find_unsupported_argument(node: Call, framework: Framework) -> UnsupportedPart | None:
    return next(
        (
            found
            for argument in node.arguments
            if (found := _find_unsupported_operand(argument, framework)) is not None
        ),
        None,
    )


def _build_part(reason: str, node: Expression) -> UnsupportedPart:
    return UnsupportedPart(reason, node.position, node.end)
