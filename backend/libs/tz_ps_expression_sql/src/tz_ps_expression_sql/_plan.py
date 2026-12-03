"""One formula resolved into a plan a warehouse can run: the leaves it reads where the
values sit, the numbers its components already hold, and the arithmetic over both as one
SQL expression. A plan names no framework, so it crosses the storage port."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Protocol, TypeVar

from tz_ps_expressions import (
    OBJECTIVE_WEIGHTING,
    PRICE,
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
    calculate_hours,
    find_declared,
    find_solved_attribute,
    is_measure,
    is_one_name,
    list_built_in_expansions,
)
from tz_ps_models import Framework, Measure
from tz_ps_models.expressions import Quantity, Selection

if TYPE_CHECKING:
    import numpy as np
    import numpy.typing as npt

from tz_ps_expression_sql._subset import (
    REDUCTIONS,
    UnsupportedPart,
    find_unsupported_part,
    find_unsupported_value_part,
)

_ENERGY_HOURS = 1

_POWER_HOURS = 0

_SUM_HOURS = (None, _POWER_HOURS, _ENERGY_HOURS)

_ABSOLUTE = "abs"

_WHERE = "where"

_WHERE_ARGUMENTS = 2
"""A where with no otherwise value, whose cells the condition leaves out of the whole
formula."""

_OBJECTIVE = "objective"

_TOTAL_TIMESTEP_WEIGHT = "total_timestep_weight"

_NEVER = "false"
"""The condition of a formula that reads a number the version does not hold. Every cell of
such a formula is a gap, so the statement reads no row at all: a sum then answers 0 and
holds it, and every other reduction holds nothing, as the engine answers them."""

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

    @property
    def framework(self) -> Framework:
        """Which measures and built-ins the formula's calls name."""
        ...

    def list_measure_components(self, measure: Measure) -> Sequence[tuple[str, str]]:
        """The component type and the name of each component the version holds ``measure``
        for, in the order a read of it with no selection gives them. A call with no
        selection reads these components, so a plan must know them before it runs."""
        ...


@dataclass(frozen=True)
class StoredLeaf:
    """One value the warehouse reads where it sits, for each component and, where it
    varies, each timestep."""

    alias: str
    component_type: str
    name: str
    """The attribute, or the measure's name."""
    components: tuple[str, ...]
    """The components this leaf's own reference matches, which is the component axis the
    engine gives it. Another leaf of the same formula can match more or fewer."""
    is_measure: bool
    is_over_time: bool
    fallback: str | None = None
    """The given leaf a component with no stored series takes instead, at every timestep.

    An attribute that can vary over time may still be one number in the document, or
    absent with the framework's default, and the engine falls back in that order. A
    series the version stores is read as it is, however many of its values are gaps, so
    the fallback reaches only a component that stores no series at all. A measure has no
    such form, so it has no fallback.
    """
    targets: tuple[str | None, ...] | None = None
    """Where a step through a reference reads this leaf, the component each one of
    ``components`` steps to, in the same order, and None where it steps to nothing.

    ``component_type`` and ``name`` then name the target's type and attribute, so the rows
    the warehouse must cover are the targets, not the components. The statement maps one
    to the other, which is what keeps a step from reading a row for every pair.
    """


@dataclass(frozen=True)
class GivenLeaf:
    """One value per component, already resolved: a constant the component holds, a
    framework default, or what a step through a reference reaches."""

    alias: str
    components: tuple[str, ...]
    numbers: tuple[float | None, ...]
    """One per component of this leaf, None where the component holds no value."""
    is_fallback: bool = False
    """Whether a stored leaf reads this leaf inside its own rows, rather than the
    statement reading it beside them. Two leaves of one role and the same numbers are one
    leaf, and two of different roles are not: a value read on its own must never take the
    alias of a leaf the statement does not join.
    """


@dataclass(frozen=True)
class TimestepLeaf:
    """One value per timestep that every component of the answer shares, which a reference
    naming one component gives. There is one number per timestep, not one per cell, so the
    whole column travels with the statement."""

    alias: str
    numbers: tuple[float | None, ...]
    """One per timestep, None where that timestep holds no number."""


@dataclass(frozen=True)
class DivisorCheck:
    """A division the plan makes. A warehouse that finds a zero divisor among the cells
    this check covers refuses the whole formula, as the engine does.

    The engine lines the two sides of a division up with each other alone, and refuses
    from those cells and the conditions that leave a cell out. So the check carries its
    own component axis and its own conditions, which are wider or narrower than the whole
    formula's:

    - ``aliases`` is every leaf the division's own two sides read, and every leaf each
      enclosing condition reads.
    - ``components`` is what the references of those leaves all match, so a filter written
      on another part of the formula does not hide a zero divisor.
    - ``conditions`` is every ``where`` condition that leaves one of these cells out,
      whether it encloses the division or sits inside either side of it.
    """

    alias: str
    sql: str
    aliases: frozenset[str]
    components: tuple[str, ...] | None
    """None where the division reads no component dimension at all, so it is one cell
    whatever the network holds."""
    conditions: tuple[str, ...]
    position: int
    end: int


@dataclass(frozen=True)
class AggregateGrouping:
    """How a plan with no reduction of its own answers: one number for each group, and for
    each timestep where the formula varies over time.

    ``codes`` names one group for each component of the plan, in the plan's own order, so
    the caller decides what a group is and the statement only adds the components of one
    group together. ``count`` bounds the rows the statement answers, with the horizon: the
    caller works it out before the read, so nothing here grows with the network.
    """

    aggregate: str
    """``sum``, ``max``, ``min`` or ``count``, over the components of one group alone.

    A mean asks for ``sum`` and divides by the cells each number counts, which the
    statement answers beside it: a caller that folds several of these numbers together
    then takes the mean of their cells, and not the mean of their means.
    """
    codes: tuple[int, ...]
    count: int
    is_split_by_sign: bool = False
    """Whether each number also carries the part its cells below zero make, which the
    caller shows apart from the rest."""


@dataclass(frozen=True)
class AggregatePlan:
    reduction: str | None
    """``sum``, ``mean``, ``max`` or ``min``, over components and timesteps together; None
    where the formula states none and the caller reduces it, through ``grouping``."""
    grouping: AggregateGrouping | None
    components: tuple[str, ...]
    """What every reference of the formula matches, which is the axis the engine's
    alignment leaves after it has lined every operand up."""
    has_components: bool
    """False where every reference names one component, so the formula answers one value
    the components share and the answer carries no component axis."""
    component_type: str
    timestep_count: int
    sql: str
    """The arithmetic of one cell, over the leaf aliases."""
    conditions: tuple[str, ...]
    """What each ``where`` of the formula keeps, as SQL over the leaf aliases."""
    stored: tuple[StoredLeaf, ...]
    given: tuple[GivenLeaf, ...]
    by_timestep: tuple[TimestepLeaf, ...]
    divisors: tuple[DivisorCheck, ...]
    weighting: tuple[float, ...]
    """What a reduction over time counts, one number per timestep."""
    weighting_name: str | None
    hours: int | None
    """How many times each value counts the hours its timestep stands for: 0 a power, 1 an
    energy, None no time dimension. A sum scales a power by ``weighting`` and leaves an
    energy as it is."""

    @property
    def has_time(self) -> bool:
        return bool(self.by_timestep) or any(leaf.is_over_time for leaf in self.stored)


GROUPED_AGGREGATES = frozenset({"sum", "max", "min", "count"})
"""What a grouped plan combines the components of one group with. A mean takes ``sum``
and divides by the cells the statement counted."""


def build_grouped_plan(
    plan: AggregatePlan,
    aggregate: str,
    codes: Sequence[int],
    count: int,
    *,
    is_split_by_sign: bool = False,
) -> AggregatePlan:
    """``plan`` answering one number for each group ``codes`` names, instead of one number
    for the whole formula. ``codes`` holds one group for each component of ``plan``, or no
    group at all where the formula reads no component axis and answers one group."""
    assert plan.reduction is None, "a formula that states its own reduction answers one number"
    assert aggregate in GROUPED_AGGREGATES, "a mean takes sum and divides by the cell count"
    assert len(codes) == len(plan.components), "one group for each component"
    assert plan.has_components or count == 1, "a formula with no component axis is one group"
    return replace(
        plan, grouping=AggregateGrouping(aggregate, tuple(codes), count, is_split_by_sign)
    )


@dataclass(frozen=True)
class _Built:
    sql: str
    hours: int | None
    weighting: str | None
    has_time: bool
    aliases: frozenset[str] = frozenset()
    conditions: tuple[str, ...] = ()
    """Each ``where`` condition inside this part of the formula, which leaves a cell of it
    out."""


@dataclass(frozen=True)
class _InForce:
    """One enclosing ``where``: what it keeps, the leaves its condition reads, and every
    condition that decides one of its cells, its own included."""

    aliases: frozenset[str]
    conditions: tuple[str, ...]


class _RefusedError(Exception):
    def __init__(self, part: UnsupportedPart) -> None:
        super().__init__(part.reason)
        self.part = part


def build_aggregate_plan(
    expression: Expression, facts: AggregateFacts
) -> AggregatePlan | UnsupportedPart:
    """``expression`` as one plan, or the first part of it that no plan can answer.

    A formula that states its own reduction answers one number. One that does not answers
    a value for each component and timestep, which the caller reduces by attaching a
    grouping with ``build_grouped_plan``.

    The caller has already parsed and checked the formula, so a plan assumes the shapes
    the check allows and refuses only what it cannot run in storage.
    """
    reduced = isinstance(expression, Call) and expression.function in REDUCTIONS
    refusal = (
        find_unsupported_part(expression, facts.framework)
        if reduced
        else find_unsupported_value_part(expression, facts.framework)
    )
    if refusal is not None:
        return refusal
    try:
        if isinstance(expression, Call) and reduced:
            return _build_plan(expression.function, expression.arguments[0], expression, facts)
        return _build_plan(None, expression, expression, facts)
    except _RefusedError as refused:
        return refused.part


def _build_plan(
    reduction: str | None, value: Expression, root: Expression, facts: AggregateFacts
) -> AggregatePlan:
    axes = _MeasureAxes(facts)
    found = _build_alignment(root, facts, axes)
    walk = _Walk(facts, axes, found.component_type, list(found.components), found.has_components)
    built = walk.build(value)
    if reduction == "sum" and built.hours not in _SUM_HOURS:
        raise _RefusedError(
            UnsupportedPart(
                f"a sum of a value counting its hours {built.hours} times is neither a "
                "power nor an energy",
                root.position,
                root.end,
            )
        )
    return AggregatePlan(
        reduction=reduction,
        grouping=None,
        components=tuple(walk.components),
        has_components=walk.has_components,
        component_type=walk.component_type,
        timestep_count=facts.timestep_count,
        sql=_build_counted(value, built.sql),
        conditions=tuple(walk.conditions),
        stored=tuple(walk.stored),
        given=tuple(walk.given),
        by_timestep=tuple(walk.by_timestep),
        divisors=tuple(walk.divisors),
        weighting=tuple(
            float(number) for number in facts.build_snapshot_weighting(built.weighting)
        ),
        weighting_name=built.weighting,
        hours=built.hours,
    )


@dataclass(frozen=True)
class _Alignment:
    component_type: str
    components: list[str]
    has_components: bool


@dataclass
class _MeasureAxes:
    """The components each measure read with no selection covers, read once for a formula
    that names the same measure twice."""

    facts: AggregateFacts
    held: dict[str, tuple[str, tuple[str, ...]]] = field(default_factory=dict)

    def read(self, measure: Measure, node: Expression) -> tuple[str, tuple[str, ...]]:
        """The one component type the version holds ``measure`` for, and the components
        under it. A measure several types hold has no single component axis, which the
        statement's rows carry, so one aggregate refuses it."""
        if measure.name in self.held:
            return self.held[measure.name]
        covered = list(self.facts.list_measure_components(measure))
        types = list(dict.fromkeys(component_type for component_type, _ in covered))
        if len(types) > 1:
            raise _RefusedError(
                UnsupportedPart(
                    f"a measure with no selection that {len(types)} component types hold, "
                    "which one aggregate does not do yet",
                    node.position,
                    node.end,
                )
            )
        found = (types[0] if types else "", tuple(name for _, name in covered))
        self.held[measure.name] = found
        return found


def _build_alignment(root: Expression, facts: AggregateFacts, axes: _MeasureAxes) -> _Alignment:
    """The component type the answer's rows carry, and the components every reference
    matches, which is the axis the engine's alignment leaves: it keeps each operation to
    the components both its sides hold.

    A formula may read two component types. The engine pairs their rows by name alone, as
    long as no single operand holds rows of several types, which nothing in this subset
    does; and it names each row for the first reference written, whatever type the other
    reads. Both are what this answers.

    A reference naming one component is left out, because the engine drops the component
    dimension there and every component of the answer reads the same value.
    """
    axis = _list_component_axes(root, facts, axes)
    if axis:
        return _Alignment(axis[0][0], _build_shared([names for _, names in axis]), True)
    named = next(_iterate_one_name_types(root, facts), None)
    if named is None:
        raise _RefusedError(
            UnsupportedPart(
                "a formula that reads no component answers without reading storage",
                root.position,
                root.end,
            )
        )
    return _Alignment(named, [], False)


def _list_component_axes(
    root: Expression, facts: AggregateFacts, axes: _MeasureAxes
) -> list[tuple[str, Sequence[str]]]:
    """One type and component list for each part of ``root`` that keeps the component
    dimension, in the order written."""
    found: list[tuple[str, Sequence[str]]] = []
    for node in _iterate_nodes(root):
        if isinstance(node, Quantity | Selection) and not is_one_name(node.filters):
            found.append((node.component_type, facts.list_matches(node)))
        elif not isinstance(node, Call):
            continue
        elif not node.arguments and is_measure(facts.framework, node.function):
            measure = facts.framework.find_measure(node.function)
            assert measure is not None, "is_measure answered for this name"
            found.append(axes.read(measure, node))
        elif _is_built_in(facts.framework, node.function):
            for expansion in list_built_in_expansions(facts.framework, node):
                found.extend(_list_component_axes(expansion, facts, axes))
    return found


def _is_built_in(framework: Framework, function: str) -> bool:
    """A built-in is declared but is not a measure: the framework works it out from the
    measures it reads."""
    return find_declared(framework, function) is not None and not is_measure(framework, function)


def _iterate_one_name_types(root: Expression, facts: AggregateFacts) -> Iterator[str]:
    for node in _iterate_nodes(root):
        if isinstance(node, Quantity | Selection) and is_one_name(node.filters):
            yield node.component_type


def _iterate_nodes(node: Expression) -> Iterator[Expression]:
    """Every node of the tree, each parent before its children."""
    yield node
    match node:
        case Negation(operand=operand) | LogicalNot(operand=operand):
            yield from _iterate_nodes(operand)
        case Operation() | Comparison() | LogicalOperation():
            yield from _iterate_nodes(node.left)
            yield from _iterate_nodes(node.right)
        case Call(arguments=arguments):
            for argument in arguments:
                yield from _iterate_nodes(argument)


_Leaf = TypeVar("_Leaf", StoredLeaf, GivenLeaf, TimestepLeaf)


def _add_once(held: list[_Leaf], leaf: _Leaf) -> str:
    """The alias of ``leaf``, or of the one already there that reads the same thing. A
    formula names the same value in a condition and in the value it keeps, and two leaves
    of one value would make the statement join its rows twice."""
    found = next((other for other in held if replace(leaf, alias=other.alias) == other), None)
    if found is not None:
        return found.alias
    held.append(leaf)
    return leaf.alias


def _build_chosen_where(condition: _Built, chosen: _Built, held: tuple[str, ...]) -> _Built:
    """A ``where`` with no otherwise value: a cell the condition does not hold for is left
    out of the whole formula, which the condition in the plan's own list does."""
    return _Built(
        chosen.sql,
        condition.hours if chosen.hours is None else chosen.hours,
        # A value that varies over time carries a weighting of its own, even where that
        # weighting has no name and counts 1 at every timestep, so only a value with no
        # time dimension takes the condition's.
        chosen.weighting if chosen.has_time else condition.weighting,
        has_time=chosen.has_time or condition.has_time,
        aliases=condition.aliases | chosen.aliases,
        conditions=_build_joined_conditions(held, chosen.conditions),
    )


def _build_either_where(condition: _Built, chosen: _Built, otherwise: _Built) -> _Built:
    """A ``where`` with its own otherwise value: every cell the condition holds a value
    for answers, one branch or the other, so nothing is left out."""
    hours = calculate_hours(Operator.ADD, chosen.hours, otherwise.hours)
    weighting = _build_combined_weighting(chosen.weighting, otherwise.weighting)
    return _Built(
        f"(CASE WHEN {condition.sql} THEN {chosen.sql} ELSE {otherwise.sql} END)",
        condition.hours if hours is None else hours,
        condition.weighting if weighting is None else weighting,
        has_time=condition.has_time or chosen.has_time or otherwise.has_time,
        aliases=condition.aliases | chosen.aliases | otherwise.aliases,
        conditions=_build_joined_conditions(
            condition.conditions, chosen.conditions, otherwise.conditions
        ),
    )


def _build_row(
    values: npt.NDArray[np.float64], is_held: npt.NDArray[np.bool_]
) -> tuple[float | None, ...]:
    """One row of a grid as plain numbers, None where the cell holds none."""
    return tuple(
        float(value) if held else None for value, held in zip(values, is_held, strict=True)
    )


def _build_shared(matched: Sequence[Sequence[str]]) -> list[str]:
    """The components every one of ``matched`` holds, in the first one's order."""
    shared = set(matched[0]).intersection(*matched[1:])
    return [name for name in matched[0] if name in shared]


@dataclass
class _Walk:
    facts: AggregateFacts
    axes: _MeasureAxes
    component_type: str
    components: list[str]
    has_components: bool
    stored: list[StoredLeaf] = field(default_factory=list)
    given: list[GivenLeaf] = field(default_factory=list)
    by_timestep: list[TimestepLeaf] = field(default_factory=list)
    divisors: list[DivisorCheck] = field(default_factory=list)
    conditions: list[str] = field(default_factory=list)
    in_force: list[_InForce] = field(default_factory=list)

    def build(self, node: Expression) -> _Built:
        match node:
            case Number(value=value):
                return _Built(self._encode_number(value), None, None, has_time=False)
            case Negation(operand=operand):
                built = self.build(operand)
                return _build_with_sql(built, f"-({built.sql})")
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
        conditions = _build_joined_conditions(left.conditions, right.conditions)
        if node.operator is Operator.DIVIDE:
            self._add_divisor(right.sql, aliases, conditions, node)
        return _Built(
            f"({left.sql} {node.operator.value} {right.sql})",
            calculate_hours(node.operator, left.hours, right.hours),
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=left.has_time or right.has_time,
            aliases=aliases,
            conditions=conditions,
        )

    def _add_divisor(
        self,
        sql: str,
        aliases: frozenset[str],
        conditions: tuple[str, ...],
        node: Operation,
    ) -> None:
        covered = (
            aliases.union(*(held.aliases for held in self.in_force)) if self.in_force else aliases
        )
        self.divisors.append(
            DivisorCheck(
                f"divisor_{len(self.divisors)}",
                sql,
                covered,
                self._build_covered_components(covered),
                _build_joined_conditions(
                    tuple(held for force in self.in_force for held in force.conditions),
                    conditions,
                ),
                node.position,
                node.operator_end,
            )
        )

    def _build_covered_components(self, aliases: frozenset[str]) -> tuple[str, ...] | None:
        """A leaf matching no component keeps its empty list here, so the division covers
        nothing and its check reads nothing, as the engine's alignment leaves it."""
        if not self.has_components:
            return None
        leaves: list[StoredLeaf | GivenLeaf] = [*self.stored, *self.given]
        matched = [leaf.components for leaf in leaves if leaf.alias in aliases]
        if not matched:
            return tuple(self.components)
        return tuple(_build_shared(matched))

    def _build_condition(self, node: Condition) -> _Built:
        if isinstance(node, LogicalNot):
            built = self.build(node.operand)
            return _build_with_sql(built, f"(NOT {built.sql})")
        left, right = self.build(node.left), self.build(node.right)
        sql = (
            _build_compared(node.comparator, left.sql, right.sql)
            if isinstance(node, Comparison)
            else f"({left.sql} {_build_logical_joiner(node.operator)} {right.sql})"
        )
        has_time = left.has_time or right.has_time
        return _Built(
            sql,
            _POWER_HOURS if has_time else None,
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=has_time,
            aliases=left.aliases | right.aliases,
            conditions=_build_joined_conditions(left.conditions, right.conditions),
        )

    def _build_call(self, node: Call) -> _Built:
        if node.function == _OBJECTIVE:
            return self._build_given_number(self.facts.objective, node)
        if node.function == _TOTAL_TIMESTEP_WEIGHT:
            return self._build_given_number(self._calculate_total_timestep_weight(), node)
        if node.function == _ABSOLUTE:
            built = self.build(node.arguments[0])
            return _build_with_sql(built, f"abs({built.sql})")
        if node.function == _WHERE:
            return self._build_where(node)
        if is_measure(self.facts.framework, node.function):
            return self._build_measure(node)
        return self._build_built_in(node)

    def _build_built_in(self, node: Call) -> _Built:
        """A built-in is worked out from other values, so the plan reads its own formula
        with the call's selection in place of each ``{components}``."""
        built_in = self.facts.framework.find_built_in(node.function)
        assert built_in is not None, "the gate refuses a built-in the core works out itself"
        (expansion,) = list_built_in_expansions(self.facts.framework, node)
        built = self.build(expansion)
        if not built_in.is_energy or not built.has_time:
            return built
        return self._build_energy(built)

    def _build_energy(self, built: _Built) -> _Built:
        """An energy built-in answers a power in each timestep, so it counts the hours its
        timestep stands for, as a stored energy already does."""
        name = self._read_energy_weighting()
        weighting = self.facts.build_snapshot_weighting(name)
        alias = self._add_by_timestep(tuple(float(number) for number in weighting))
        return _Built(
            f"({built.sql} * {alias})",
            _ENERGY_HOURS,
            name,
            has_time=True,
            aliases=built.aliases | {alias},
            conditions=built.conditions,
        )

    def _calculate_total_timestep_weight(self) -> float:
        name = self.facts.energy_weighting_name
        return float(self.facts.build_snapshot_weighting(name).sum())

    def _build_given_number(self, value: float | None, node: Expression) -> _Built:
        """One number of the whole version, read before the statement runs. A version that
        holds none makes every cell of the formula a gap, which the never-held condition
        says; the number still stands in the SQL, because a division by it is refused over
        the cells it is taken in, and that condition leaves every one of them out."""
        if value is None:
            self.conditions.append(_NEVER)
            return _Built(
                "(CAST('0.0' AS DOUBLE))", None, None, has_time=False, conditions=(_NEVER,)
            )
        return _Built(self._encode_number(value), None, None, has_time=False)

    def _build_where(self, node: Call) -> _Built:
        condition = self.build(node.arguments[0])
        held = _build_joined_conditions((condition.sql,), condition.conditions)
        if len(node.arguments) == _WHERE_ARGUMENTS:
            self.conditions.append(condition.sql)
            chosen = self._build_branch(node.arguments[1], condition.aliases, held)
            return _build_chosen_where(condition, chosen, held)
        chosen = self._build_branch(node.arguments[1], condition.aliases, held)
        otherwise = self._build_branch(
            node.arguments[2],
            condition.aliases,
            _build_joined_conditions((f"NOT ({condition.sql})",), condition.conditions),
        )
        self._validate_branches_read_alike(condition, chosen, otherwise, node)
        return _build_either_where(condition, chosen, otherwise)

    def _build_branch(
        self, node: Expression, aliases: frozenset[str], held: tuple[str, ...]
    ) -> _Built:
        self.in_force.append(_InForce(aliases, held))
        try:
            return self.build(node)
        finally:
            self.in_force.pop()

    def _validate_branches_read_alike(
        self, condition: _Built, chosen: _Built, otherwise: _Built, node: Call
    ) -> None:
        """One aggregate reads a cell only where every value the cell names is held, so a
        value one branch alone reads would take the cell away from the other branch too.
        Where both branches read the same values, and where either reads only what the
        condition already reads, the two agree."""
        if chosen.aliases - condition.aliases == otherwise.aliases - condition.aliases:
            return
        raise _RefusedError(
            UnsupportedPart(
                "a where whose two values read different stored values, which one "
                "aggregate does not do yet",
                node.position,
                node.end,
            )
        )

    def _build_measure(self, node: Call) -> _Built:
        measure = find_declared(self.facts.framework, node.function)
        assert measure is not None, "the subset refuses every other function"
        selection = node.arguments[0] if node.arguments else None
        assert selection is None or isinstance(selection, Selection)
        if selection is not None and is_one_name(selection.filters):
            return self._build_one_name_measure(measure, selection, node)
        component_type, names = self._read_measure_axis(measure, selection, node)
        alias = self._add_stored(
            StoredLeaf(
                self._build_stored_alias(),
                component_type,
                measure.name,
                names,
                is_measure=True,
                is_over_time=measure.is_over_time,
            )
        )
        return self._build_measure_cell(measure, alias)

    def _read_measure_axis(
        self, measure: Measure, selection: Selection | None, node: Call
    ) -> tuple[str, tuple[str, ...]]:
        if selection is None:
            return self.axes.read(measure, node)
        return selection.component_type, tuple(self.facts.list_matches(selection))

    def _build_measure_cell(self, measure: Measure, alias: str) -> _Built:
        if not measure.is_over_time:
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        name = OBJECTIVE_WEIGHTING if measure.is_money else self._read_energy_weighting()
        return _Built(alias, _ENERGY_HOURS, name, has_time=True, aliases=frozenset({alias}))

    def _build_one_name_measure(self, measure: Measure, selection: Selection, node: Call) -> _Built:
        """A measure of one named component answers without the component dimension, so
        every component of the answer reads the same number. A name no component holds
        makes every cell a gap."""
        cells = self.facts.read_measure(measure, selection)
        if len(cells.values) != 1:
            return self._build_given_number(None, node)
        numbers = _build_row(cells.values[0], cells.is_held[0])
        if not measure.is_over_time:
            return self._build_given_number(numbers[0], node)
        return self._build_measure_cell(measure, self._add_by_timestep(numbers))

    def _build_quantity(self, node: Quantity) -> _Built:
        if is_one_name(node.filters):
            return self._build_one_name_quantity(node)
        names = tuple(self.facts.list_matches(node))
        owner, targets = self._read_targets(node, names)
        attribute = find_solved_attribute(self.facts, owner, node.attribute)
        facts = self.facts.find_attribute(owner, attribute)
        assert facts is not None, "the check refuses an attribute the type does not declare"
        if not facts.is_over_time:
            alias = self._add_given(owner, attribute, targets, names)
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        fallback = self._add_fallback(owner, attribute, targets, names)
        alias = self._add_stored(
            StoredLeaf(
                self._build_stored_alias(),
                owner,
                attribute,
                names,
                is_measure=False,
                is_over_time=True,
                fallback=fallback,
                targets=None if node.step is None else tuple(targets),
            )
        )
        name = OBJECTIVE_WEIGHTING if (owner, attribute) == PRICE else self._read_energy_weighting()
        return _Built(
            alias, _POWER_HOURS, name, has_time=True, aliases=frozenset({alias, fallback})
        )

    def _build_one_name_quantity(self, node: Quantity) -> _Built:
        """A reference naming one component answers without the component dimension, so
        every component of the answer reads the same value. A name no component holds
        makes every cell a gap, as it does for the engine."""
        names = tuple(self.facts.list_matches(node))
        if len(names) != 1:
            return self._build_given_number(None, node)
        owner, targets = self._read_targets(node, names)
        attribute = find_solved_attribute(self.facts, owner, node.attribute)
        facts = self.facts.find_attribute(owner, attribute)
        assert facts is not None, "the check refuses an attribute the type does not declare"
        if not facts.is_over_time:
            values, is_held = self.facts.read_values(owner, attribute, list(targets), False)
            return self._build_given_number(_build_row(values[0], is_held[0])[0], node)
        values, is_held = self.facts.read_values(owner, attribute, list(targets), True)
        alias = self._add_by_timestep(_build_row(values[0], is_held[0]))
        name = OBJECTIVE_WEIGHTING if (owner, attribute) == PRICE else self._read_energy_weighting()
        return _Built(alias, _POWER_HOURS, name, has_time=True, aliases=frozenset({alias}))

    def _add_by_timestep(self, numbers: tuple[float | None, ...]) -> str:
        leaf = TimestepLeaf(f"by_timestep_{len(self.by_timestep)}", numbers)
        return _add_once(self.by_timestep, leaf)

    def _read_targets(self, node: Quantity, names: Sequence[str]) -> tuple[str, list[str | None]]:
        if node.step is None:
            return node.component_type, list(names)
        facts = self.facts.find_attribute(node.component_type, node.step)
        assert facts is not None and facts.references is not None
        targets = self.facts.read_references(node.component_type, node.step, list(names))
        return facts.references, list(targets)

    def _build_stored_alias(self) -> str:
        return f"stored_{len(self.stored)}"

    def _add_stored(self, leaf: StoredLeaf) -> str:
        return _add_once(self.stored, leaf)

    def _add_given(
        self,
        owner: str,
        attribute: str,
        targets: Sequence[str | None],
        components: tuple[str, ...],
    ) -> str:
        numbers = self._read_given_numbers(owner, attribute, targets)
        return _add_once(self.given, GivenLeaf(f"given_{len(self.given)}", components, numbers))

    def _add_fallback(
        self,
        owner: str,
        attribute: str,
        targets: Sequence[str | None],
        components: tuple[str, ...],
    ) -> str:
        numbers = self._read_given_numbers(owner, attribute, targets)
        leaf = GivenLeaf(f"fallback_{len(self.given)}", components, numbers, is_fallback=True)
        return _add_once(self.given, leaf)

    def _read_given_numbers(
        self, owner: str, attribute: str, targets: Sequence[str | None]
    ) -> tuple[float | None, ...]:
        values, is_held = self.facts.read_values(owner, attribute, list(targets), False)
        return tuple(
            float(value) if held else None
            for value, held in zip(values[:, 0], is_held[:, 0], strict=True)
        )

    def _read_energy_weighting(self) -> str | None:
        return self.facts.energy_weighting_name

    def _encode_number(self, value: float) -> str:
        # DuckDB reads a decimal literal as DECIMAL and casts that to DOUBLE, which moves
        # the last bit: 0.9279221811391891 reads back as 0.9279221811391892. A cast from a
        # string reads it as the float the parser gave, and reads 'inf' and 'nan' as
        # numpy reads them, so a stored infinity crosses whole.
        return f"(CAST('{value!r}' AS DOUBLE))"


def build_series_components(plan: AggregatePlan) -> dict[tuple[str, str], frozenset[str]]:
    """The components each series leaf of ``plan`` reads, by the component type and the
    attribute it reads them under, with the type folded to lower case because a formula
    can spell it in another case than a stored document does.

    A leaf one division reads can match more components than the whole formula answers
    over, so each leaf's own list goes in. A caller that binds the values gives the
    statement these components and no others, and one that reads a stored series pays for
    each component it binds.
    """
    held: dict[tuple[str, str], set[str]] = {}
    for leaf in plan.stored:
        if leaf.is_measure:
            continue
        pair = (leaf.component_type.strip().lower(), leaf.name)
        held.setdefault(pair, set()).update(_list_read_names(leaf))
    return {pair: frozenset(names) for pair, names in held.items()}


def _list_read_names(leaf: StoredLeaf) -> list[str]:
    """A leaf a step reads holds the target's series, so the names to read are the
    components the step reaches, not the ones it starts from."""
    if leaf.targets is None:
        return list(leaf.components)
    return [name for name in leaf.targets if name is not None]


def _build_joined_conditions(*parts: Sequence[str]) -> tuple[str, ...]:
    """Each condition once, in the order it was met: the same ``where`` can reach a cell
    through both sides of an operation."""
    return tuple(dict.fromkeys(held for part in parts for held in part))


def _build_combined_weighting(left: str | None, right: str | None) -> str | None:
    """A value that reads a bus's price keeps the price's weighting, as PyPSA's revenue
    does. The engine applies this rule to its weighting objects; a plan carries the name,
    because a weighting a framework does not declare counts 1 at every timestep."""
    if left is None or right == OBJECTIVE_WEIGHTING:
        return right
    return left


def _build_counted(node: Expression, sql: str) -> str:
    """A condition the reduction reads counts 1 where it holds and 0 where it does not, as
    the engine's own ``astype`` makes it. Every other value is already a number."""
    if isinstance(node, Comparison | LogicalOperation | LogicalNot):
        return f"({sql})::DOUBLE"
    return sql


def _build_compared(comparator: Comparator, left: str, right: str) -> str:
    """The engine compares with numpy, which answers false for every comparison that reads
    a NaN, and true only for `not equal`. DuckDB orders a NaN above every number, so it
    answers true for `>` and `>=`, and holds two NaNs equal."""
    if comparator is Comparator.NOT_EQUAL:
        return f"(isnan({left}) OR isnan({right}) OR {left} <> {right})"
    held = f"NOT isnan({left}) AND NOT isnan({right})"
    return f"({held} AND {left} {_COMPARATORS[comparator]} {right})"


def _build_logical_joiner(operator: LogicalOperator) -> str:
    return "AND" if operator is LogicalOperator.AND else "OR"


def _build_with_sql(built: _Built, sql: str) -> _Built:
    return _Built(
        sql,
        built.hours,
        built.weighting,
        has_time=built.has_time,
        aliases=built.aliases,
        conditions=built.conditions,
    )
