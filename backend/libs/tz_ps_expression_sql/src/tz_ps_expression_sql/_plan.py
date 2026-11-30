"""One formula resolved into a plan a warehouse can run: the leaves it reads where the
values sit, the numbers its components already hold, and the arithmetic over both as one
SQL expression. A plan names no framework, so it crosses the storage port."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np
from tz_ps_expressions import (
    Call,
    Comparator,
    Comparison,
    Condition,
    Expression,
    LogicalNot,
    LogicalOperation,
    LogicalOperator,
    Negation,
    Number,
    Operation,
    Operator,
    ValueSource,
    find_measure,
    iterate_references,
)
from tz_ps_models.expressions import AttributeKind, Quantity

from tz_ps_expression_sql._subset import UnsupportedPart, find_unsupported_part

SOLVED_SUFFIX = "_opt"

OBJECTIVE_WEIGHTING = "objective"

CURRENCY = "currency"

_PRICE = ("Bus", "marginal_price")
"""A bus's price, and money, reduce over time by the objective weighting; every other
value by the weighting that counts energy."""

_ENERGY_HOURS = 1

_POWER_HOURS = 0

_SUM_HOURS = (None, _POWER_HOURS, _ENERGY_HOURS)

_ABSOLUTE = "abs"

_WHERE = "where"

_COMPARATORS = {
    Comparator.EQUAL: "=",
    Comparator.NOT_EQUAL: "<>",
    Comparator.LESS: "<",
    Comparator.LESS_EQUAL: "<=",
    Comparator.GREATER: ">",
    Comparator.GREATER_EQUAL: ">=",
}


class AggregateFacts(ValueSource, Protocol):
    """What a plan reads of one version besides the values the warehouse holds."""

    @property
    def timestep_count(self) -> int: ...


@dataclass(frozen=True)
class StoredLeaf:
    """One value the warehouse reads where it sits, for each component and, where it
    varies, each timestep."""

    alias: str
    component_type: str
    name: str
    """The attribute, or the measure's name."""
    is_measure: bool
    is_over_time: bool
    fallback: str | None = None
    """The given leaf a component with no stored series takes instead, at every timestep.

    An attribute that can vary over time may still be one number in the document, or
    absent with the framework's default, and the engine falls back in that order. A
    measure has no such form, so it has no fallback.
    """


@dataclass(frozen=True)
class GivenLeaf:
    """One value per component, already resolved: a constant the component holds, a
    framework default, or what a step through a reference reaches."""

    alias: str
    numbers: tuple[float | None, ...]
    """One per component of the plan, None where the component holds no value."""


@dataclass(frozen=True)
class DivisorCheck:
    """A division the plan makes. A warehouse that finds a zero divisor among the cells
    this check covers refuses the whole formula, as the engine does.

    ``aliases`` is every leaf the division's own two sides read, and every leaf the
    enclosing conditions read. The engine decides a refusal from those cells alone, not
    from the cells the whole formula holds, so a check over fewer leaves would miss a
    refusal that the engine makes.
    """

    alias: str
    sql: str
    aliases: frozenset[str]
    conditions: tuple[str, ...]
    position: int
    end: int


@dataclass(frozen=True)
class AggregatePlan:
    reduction: str
    """``sum``, ``mean``, ``max`` or ``min``, over components and timesteps together."""
    components: tuple[str, ...]
    component_type: str
    timestep_count: int
    sql: str
    """The arithmetic of one cell, over the leaf aliases."""
    conditions: tuple[str, ...]
    """What each enclosing ``where`` keeps, as SQL over the leaf aliases."""
    stored: tuple[StoredLeaf, ...]
    given: tuple[GivenLeaf, ...]
    divisors: tuple[DivisorCheck, ...]
    weighting: tuple[float, ...]
    """What a reduction over time counts, one number per timestep."""
    hours: int | None
    """How many times each value counts the hours its timestep stands for: 0 a power, 1 an
    energy, None no time dimension. A sum scales a power by ``weighting`` and leaves an
    energy as it is."""

    @property
    def has_time(self) -> bool:
        return any(leaf.is_over_time for leaf in self.stored)


@dataclass(frozen=True)
class _Built:
    sql: str
    hours: int | None
    weighting: str | None
    has_time: bool
    aliases: frozenset[str] = frozenset()


@dataclass(frozen=True)
class _InForce:
    """One enclosing ``where``: what it keeps, and the leaves its condition reads."""

    sql: str
    aliases: frozenset[str]


class _Refused(Exception):
    def __init__(self, part: UnsupportedPart) -> None:
        super().__init__(part.reason)
        self.part = part


def build_aggregate_plan(
    expression: Expression, facts: AggregateFacts
) -> AggregatePlan | UnsupportedPart:
    """``expression`` as one plan, or the first part of it that no plan can answer.

    The caller has already parsed and checked the formula, so a plan assumes the shapes
    the check allows and refuses only what it cannot run in storage.
    """
    refusal = find_unsupported_part(expression)
    if refusal is not None:
        return refusal
    assert isinstance(expression, Call)
    try:
        return _build_plan(expression, facts)
    except _Refused as refused:
        return refused.part


def _build_plan(root: Call, facts: AggregateFacts) -> AggregatePlan:
    walk = _Walk(facts, *_build_alignment(root, facts))
    built = walk.build(root.arguments[0])
    if root.function == "sum" and built.hours not in _SUM_HOURS:
        raise _Refused(
            UnsupportedPart(
                f"a sum of a value counting its hours {built.hours} times is neither a "
                "power nor an energy",
                root.position,
                root.end,
            )
        )
    return AggregatePlan(
        reduction=root.function,
        components=tuple(walk.components),
        component_type=walk.component_type,
        timestep_count=facts.timestep_count,
        sql=built.sql,
        conditions=tuple(walk.conditions),
        stored=tuple(walk.stored),
        given=tuple(walk.given),
        divisors=tuple(walk.divisors),
        weighting=tuple(
            float(number) for number in facts.build_snapshot_weighting(built.weighting)
        ),
        hours=built.hours,
    )


def _build_alignment(root: Call, facts: AggregateFacts) -> tuple[str, list[str]]:
    """The one component type every reference names, and the components all of them match,
    which is how the engine aligns the rows it combines."""
    references = list(iterate_references(root))
    if not references:
        raise _Refused(
            UnsupportedPart(
                "a formula that reads no component answers without reading storage",
                root.position,
                root.end,
            )
        )
    types = {reference.component_type for reference in references}
    if len(types) > 1:
        raise _Refused(
            UnsupportedPart(
                f"a formula over the component types {', '.join(sorted(types))}, which one "
                "aggregate does not do yet",
                root.position,
                root.end,
            )
        )
    matched = [facts.list_matches(reference) for reference in references]
    shared = set(matched[0]).intersection(*matched[1:])
    return types.pop(), [name for name in matched[0] if name in shared]


@dataclass
class _Walk:
    facts: AggregateFacts
    component_type: str
    components: list[str]
    stored: list[StoredLeaf] = field(default_factory=list)
    given: list[GivenLeaf] = field(default_factory=list)
    divisors: list[DivisorCheck] = field(default_factory=list)
    conditions: list[str] = field(default_factory=list)
    in_force: list[_InForce] = field(default_factory=list)

    def build(self, node: Expression) -> _Built:
        match node:
            case Number(value=value):
                return _Built(_encode_number(value), None, None, has_time=False)
            case Negation(operand=operand):
                built = self.build(operand)
                return _replace_sql(built, f"-({built.sql})")
            case Operation():
                return self._build_operation(node)
            case Quantity():
                return self._build_quantity(node)
            case Call():
                return self._build_call(node)
            case Comparison() | LogicalOperation() | LogicalNot():
                return self._build_condition(node)
        raise AssertionError("the subset refuses every other node")

    def _build_operation(self, node: Operation) -> _Built:
        left, right = self.build(node.left), self.build(node.right)
        aliases = left.aliases | right.aliases
        if node.operator is Operator.DIVIDE:
            self._add_divisor(right.sql, aliases, node)
        return _Built(
            f"({left.sql} {node.operator.value} {right.sql})",
            _calculate_hours(node.operator, left.hours, right.hours),
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=left.has_time or right.has_time,
            aliases=aliases,
        )

    def _add_divisor(self, sql: str, aliases: frozenset[str], node: Operation) -> None:
        """The check covers the division's own two sides and every enclosing condition,
        which is what the engine reads when it decides to refuse."""
        covered = (
            aliases.union(*(held.aliases for held in self.in_force)) if self.in_force else aliases
        )
        self.divisors.append(
            DivisorCheck(
                f"divisor_{len(self.divisors)}",
                sql,
                covered,
                tuple(held.sql for held in self.in_force),
                node.position,
                node.operator_end,
            )
        )

    def _build_condition(self, node: Condition) -> _Built:
        if isinstance(node, LogicalNot):
            built = self.build(node.operand)
            return _replace_sql(built, f"(NOT {built.sql})")
        left, right = self.build(node.left), self.build(node.right)
        joiner = (
            _COMPARATORS[node.comparator]
            if isinstance(node, Comparison)
            else _build_logical_joiner(node.operator)
        )
        has_time = left.has_time or right.has_time
        return _Built(
            f"({left.sql} {joiner} {right.sql})",
            _POWER_HOURS if has_time else None,
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=has_time,
            aliases=left.aliases | right.aliases,
        )

    def _build_call(self, node: Call) -> _Built:
        if node.function == _ABSOLUTE:
            built = self.build(node.arguments[0])
            return _replace_sql(built, f"abs({built.sql})")
        if node.function == _WHERE:
            return self._build_where(node)
        return self._build_measure(node)

    def _build_where(self, node: Call) -> _Built:
        condition = self.build(node.arguments[0])
        self.conditions.append(condition.sql)
        self.in_force.append(_InForce(condition.sql, condition.aliases))
        try:
            chosen = self.build(node.arguments[1])
        finally:
            self.in_force.pop()
        return _Built(
            chosen.sql,
            condition.hours if chosen.hours is None else chosen.hours,
            chosen.weighting or condition.weighting,
            has_time=chosen.has_time or condition.has_time,
            aliases=condition.aliases | chosen.aliases,
        )

    def _build_measure(self, node: Call) -> _Built:
        measure = find_measure(node.function)
        assert measure is not None, "the subset refuses every other function"
        alias = self._add_stored(self.component_type, measure.name, measure.is_over_time, True)
        if not measure.is_over_time:
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        name = OBJECTIVE_WEIGHTING if measure.unit == CURRENCY else self._read_energy_weighting()
        return _Built(alias, _ENERGY_HOURS, name, has_time=True, aliases=frozenset({alias}))

    def _build_quantity(self, node: Quantity) -> _Built:
        owner, targets = self._read_targets(node)
        attribute = self._find_solved_attribute(owner, node.attribute)
        facts = self.facts.find_attribute(owner, attribute)
        assert facts is not None, "the check refuses an attribute the type does not declare"
        if not facts.is_over_time:
            alias = self._add_given(owner, attribute, targets)
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        if node.step is not None:
            raise _Refused(
                UnsupportedPart(
                    "a step through a reference to a value that varies over time, which "
                    "one aggregate does not do yet",
                    node.position,
                    node.end,
                )
            )
        fallback = self._add_given(owner, attribute, targets)
        alias = self._add_stored(owner, attribute, True, False, fallback=fallback)
        name = (
            OBJECTIVE_WEIGHTING if (owner, attribute) == _PRICE else self._read_energy_weighting()
        )
        return _Built(
            alias, _POWER_HOURS, name, has_time=True, aliases=frozenset({alias, fallback})
        )

    def _read_targets(self, node: Quantity) -> tuple[str, list[str | None]]:
        if node.step is None:
            return node.component_type, list(self.components)
        facts = self.facts.find_attribute(node.component_type, node.step)
        assert facts is not None and facts.references is not None
        targets = self.facts.read_references(node.component_type, node.step, self.components)
        return facts.references, list(targets)

    def _find_solved_attribute(self, component_type: str, attribute: str) -> str:
        """A variable's solved value is the result named ``<variable>_opt`` where the type
        declares one, as a capacity's is, and the variable itself otherwise."""
        facts = self.facts.find_attribute(component_type, attribute)
        if facts is None or facts.kind is not AttributeKind.VARIABLE:
            return attribute
        solved = self.facts.find_attribute(component_type, attribute + SOLVED_SUFFIX)
        if solved is None or solved.kind is not AttributeKind.RESULT:
            return attribute
        return attribute + SOLVED_SUFFIX

    def _add_stored(
        self,
        component_type: str,
        name: str,
        is_over_time: bool,
        is_measure: bool,
        fallback: str | None = None,
    ) -> str:
        alias = f"stored_{len(self.stored)}"
        self.stored.append(
            StoredLeaf(
                alias,
                component_type,
                name,
                is_measure=is_measure,
                is_over_time=is_over_time,
                fallback=fallback,
            )
        )
        return alias

    def _add_given(self, owner: str, attribute: str, targets: Sequence[str | None]) -> str:
        values, is_held = self.facts.read_values(owner, attribute, targets, False)
        alias = f"given_{len(self.given)}"
        numbers = tuple(
            float(value) if held else None
            for value, held in zip(values[:, 0], is_held[:, 0], strict=True)
        )
        self.given.append(GivenLeaf(alias, numbers))
        return alias

    def _read_energy_weighting(self) -> str | None:
        return self.facts.energy_weighting_name


def _calculate_hours(operator: Operator, left: int | None, right: int | None) -> int | None:
    """As ``tz_ps_expressions`` counts them: a side with no time dimension counts no
    hours, so a sum or a difference takes the other side's."""
    if left is None and right is None:
        return None
    match operator:
        case Operator.MULTIPLY:
            return (left or 0) + (right or 0)
        case Operator.DIVIDE:
            return (left or 0) - (right or 0)
    return right if left is None else left


def _build_combined_weighting(left: str | None, right: str | None) -> str | None:
    """A value that reads a bus's price keeps the price's weighting, as PyPSA's revenue
    does."""
    if left is None or right == OBJECTIVE_WEIGHTING:
        return right
    return left


def _build_logical_joiner(operator: LogicalOperator) -> str:
    return "AND" if operator is LogicalOperator.AND else "OR"


def _replace_sql(built: _Built, sql: str) -> _Built:
    return _Built(sql, built.hours, built.weighting, has_time=built.has_time, aliases=built.aliases)


def _encode_number(value: float) -> str:
    if not np.isfinite(value):
        raise _Refused(UnsupportedPart("a formula holding a number that is not finite", 0, 0))
    return f"({value!r}::DOUBLE)"
