"""One formula resolved into a plan a warehouse can run: the leaves it reads where the
values sit, the numbers its components already hold, and the arithmetic over both as one
SQL expression. A plan names no framework, so it crosses the storage port."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Protocol, TypeVar, runtime_checkable

from tz_ps_expressions import (
    CAPACITY_FACTOR,
    COMPONENTS,
    OPTIMAL_CAPACITY,
    REVENUE,
    SUPPLY,
    TIME,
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
    UnlabelledReadError,
    ValueSource,
    calculate_hours,
    find_declared,
    find_formula,
    find_solved_attribute,
    is_measure,
    is_one_name,
    list_built_in_expansions,
)
from tz_ps_models import ComponentKey, ConstraintCheckError, Framework, Measure, OnceCharge
from tz_ps_models.expressions import Cells, Quantity, Selection

if TYPE_CHECKING:
    import numpy as np
    import numpy.typing as npt

from tz_ps_expression_sql._subset import (
    INNER_REDUCTIONS,
    REDUCTIONS,
    UnsupportedPart,
    find_unsupported_part,
    find_unsupported_value_part,
)

_ENERGY_HOURS = 1

POWER_HOURS = 0
"""The ``hours`` of a power, which a sum over time scales by the weighting."""

_SUM_HOURS = (None, POWER_HOURS, _ENERGY_HOURS)

_ABSOLUTE = "abs"

_WHERE = "where"

_COUNT = "count"

_MEAN = "mean"

MEASURE_TOTAL = "measure_total"
"""The reduction a generic built-in reads a measure over the horizon with: it answers no
value for a component that holds no number of the measure, where a sum of nothing is 0."""

_WHERE_ARGUMENTS = 2
"""A where with no otherwise value, whose cells the condition leaves out of the whole
formula."""

_OBJECTIVE = "objective"

_TOTAL_TIMESTEP_WEIGHT = "total_timestep_weight"

_GAP = "(CAST(NULL AS DOUBLE))"
"""A number the version does not hold. It is a gap in each cell that reads it, and it does
not reach a branch of a ``where`` that does not read it."""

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
    def first_timestep(self) -> int:
        """Where the ``timestep_count`` timesteps start in the version's own time axis. A
        window over the version moves it, and each stored row is read from there."""
        ...

    @property
    def framework(self) -> Framework:
        """Which measures and built-ins the formula's calls name."""
        ...

    def list_measure_components(self, measure: Measure) -> Sequence[tuple[str, str]]:
        """The component type and the name of each component the version holds ``measure``
        for, in the order a read of it with no selection gives them. A call with no
        selection reads these components, so a plan must know them before it runs."""
        ...


@runtime_checkable
class LabelFacts(Protocol):
    """Facts that read each value at one label of each dimension the version holds."""

    @property
    def coordinates(self) -> tuple[tuple[str, str], ...]:
        """Each dimension and the key of the label every read answers for, in the order of
        the dimensions' names."""
        ...

    def build_at_labels_of(self, expression: Expression) -> AggregateFacts:
        """These facts at the labels ``expression`` names. Raises ConstraintCheckError
        where the formula cannot be read at one label of each dimension."""
        ...

    def find_member_read(
        self, component_type: str, attribute: str, names: Sequence[str | None]
    ) -> tuple[str, frozenset[str]] | None:
        """The name ``attribute`` is held under at these labels, and those of ``names``
        whose series is read under it. None where these facts name no label."""
        ...


@dataclass(frozen=True)
class StoredLeaf:
    """One value the warehouse reads where it sits, for each component and, where it
    varies, each timestep."""

    alias: str
    component_type: str | None
    """The one type this leaf reads under, or None where it reads each type its own
    components name, as a measure with no selection that several types hold does. A read
    under one type needs no type in its join, because a name is unique inside its type."""
    name: str
    """The attribute, or the measure's name."""
    components: tuple[ComponentKey, ...]
    """The components this leaf's own reference matches, which is the leaf's component
    axis. Another leaf of the same formula can match more or fewer."""
    is_measure: bool
    is_over_time: bool
    is_optional: bool = False
    """A leaf whose absent value leaves the cell standing rather than taking it away.

    Two reads need one. The once-charged part of ``opex`` reads 0 where it is absent,
    because a component that never starts up charges nothing for starting up and still
    holds its other costs. A value one branch of a ``where`` alone reads is absent as a
    gap, so that branch holds no cell there and the other branch keeps its own.
    """
    fallback: str | None = None
    """The given leaf a component with no stored series takes instead, at every timestep.

    An attribute that can vary over time may still be one number in the document, or
    absent with the framework's default, and the statement falls back in that order. A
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
    is_selected: bool = False
    """Whether a selection names this measure leaf's components, so that a reader of the
    rows needs only ``components`` and not every component that holds the measure."""
    members: tuple[str, frozenset[str]] | None = None
    """Where some components hold this leaf's series for one label, the name it is held
    under and those components. Each of them reads its rows under that name and no row
    under ``name``, whether or not it stores a series there: the label's value comes before
    the plain one. A step names the components it reaches."""


@dataclass(frozen=True)
class GivenLeaf:
    """One value per component, already resolved: a constant the component holds, a
    framework default, or what a step through a reference reaches."""

    alias: str
    components: tuple[ComponentKey, ...]
    numbers: tuple[float | None, ...]
    """One per component of this leaf, None where the component holds no value."""
    is_optional: bool = False
    """As ``StoredLeaf.is_optional``."""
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
    is_optional: bool = False
    """A leaf whose absent number leaves the cell standing rather than taking that timestep
    away from every component, which a value one branch of a ``where`` alone reads needs."""


@dataclass(frozen=True)
class ReducedLeaf:
    """One value a reduction written inside the formula answers, which the statement works
    out from cells of its own and reads beside the cells around it.

    ``over`` is the axis the reduction removes, as the value it reads holds that axis rather
    than as the formula writes it: ``time`` leaves one value per component, ``components``
    one value per timestep, and None one value for the whole version. A reduction over the
    components of a value with no time axis therefore carries None. ``aliases`` is the
    leaves these cells read, and ``components`` the axis they cover, which is wider or
    narrower than the axis of the formula around them.
    """

    alias: str
    reduction: str
    over: str | None
    sql: str
    """The arithmetic of one of its own cells, over the leaf aliases."""
    conditions: tuple[str, ...]
    aliases: frozenset[str]
    components: tuple[ComponentKey, ...]
    has_components: bool
    has_time: bool
    weighting: tuple[float, ...]
    hours: int | None
    once: str | None = None
    """What each of its cells charges once, where a mean of them divides that part by the
    number of cells instead of by the weighting."""
    is_optional: bool = False
    """A leaf whose absent value leaves the cell standing rather than taking that timestep
    away from every component, which a value one branch of a ``where`` alone reads needs."""

    @property
    def is_by_component(self) -> bool:
        return self.over == TIME

    @property
    def is_by_timestep(self) -> bool:
        return self.over == COMPONENTS


@dataclass(frozen=True)
class DivisorCheck:
    """A division the plan makes. A warehouse that finds a zero divisor among the cells
    this check covers refuses the whole formula.

    A division lines its two sides up with each other alone, and refuses from those cells
    and the conditions that leave a cell out. So the check carries its own component axis
    and its own conditions, which are wider or narrower than the whole formula's:

    - ``aliases`` is every leaf the division's own two sides read, and every leaf each
      enclosing condition reads.
    - ``components`` is what the references of those leaves all match, so a filter written
      on another part of the formula does not hide a zero divisor.
    - ``conditions`` is every ``where`` condition that leaves one of these cells out,
      whether it encloses the division or sits inside either side of it.
    """

    alias: str
    dividend: str
    """The left side, because a division reads only the cells where both sides hold a
    value."""
    sql: str
    aliases: frozenset[str]
    components: tuple[ComponentKey, ...] | None
    """None where the division reads no component dimension at all, so it is one cell
    whatever the network holds."""
    conditions: tuple[str, ...]
    position: int
    end: int
    is_in_reduction: bool = False
    """Whether a reduction written in the formula holds the division, which then reads
    the whole horizon, where the rest of the formula reads the window alone."""
    selections: tuple[DivisorSelection, ...] = ()
    """The ``where`` branches around the reductions that hold the division. A branch takes
    the whole reduced value, so the division refuses in every cell of a value that one
    cell of the branch selects."""


@dataclass(frozen=True)
class DivisorSelection:
    """The branches that select the reductions holding a division, judged over their own
    cells: the components their innermost condition lines up on, and the timesteps of the
    formula outside those reductions.

    ``removed`` is every axis those reductions remove, so one reduced value is selected
    where any cell that shares its kept axes is. ``is_in_reduction`` says a reduction
    further out holds these cells, which then read the whole horizon."""

    conditions: tuple[str, ...]
    aliases: frozenset[str]
    components: tuple[ComponentKey, ...] | None
    removed: frozenset[str]
    is_in_reduction: bool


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
    over_time: str | None = None
    """``sum`` or ``mean`` where the statement reduces the time axis away itself, so it
    answers one row for each group rather than one for each group and timestep. None keeps
    the time axis, and the caller reduces it.

    A caller asks for this only where nothing it does afterwards needs the rows: no time
    key, no window and no limit that folds one group into another. A mean over the
    components is then taken here too, because a mean over time of the sums is not the mean
    over time of the means."""

    window: tuple[int, int] | None = None
    """The timesteps the answer keeps, as the first and one past the last, where the caller
    asked for fewer than the horizon. The statement then reads those timesteps alone, and
    it still names each answered row by its place in the whole horizon. None reads every
    timestep.

    A reduction written inside the formula reads the whole horizon whatever this holds, so
    a formula that holds one reads every timestep of its own leaves as well."""

    is_split_by_sign: bool = False
    """Whether each number also carries the part its cells below zero make, which the
    caller shows apart from the rest."""

    bucket_starts: tuple[int, ...] | None = None
    """Where ``over_time`` reduces each bucket of timesteps rather than the whole window:
    the first timestep of each bucket, by its place in the horizon. Each answered row then
    names its bucket by that first timestep."""

    key_groups: tuple[tuple[int, ...], ...] = ()
    """For each key the caller ranks the groups by, the group that each group's value of
    that key answers as, numbered on from ``count`` without a gap. The statement answers each
    such group beside the others, from the cells of every group it holds, so a caller that
    reduces over time here can still rank a key by the figure of each of its values.

    A mean over time of two groups is not the mean of their two figures, so the caller
    cannot rank by adding the groups' rows up. Empty answers the ``count`` groups alone."""

    @property
    def answered_count(self) -> int:
        """The groups the statement answers rows for, the key groups included."""
        return self.count + sum(len(set(groups)) for groups in self.key_groups)


@dataclass(frozen=True)
class AggregatePlan:
    reduction: str | None
    """``sum``, ``mean``, ``max`` or ``min``, over components and timesteps together; None
    where the formula states none and the caller reduces it, through ``grouping``."""
    grouping: AggregateGrouping | None
    components: tuple[ComponentKey, ...]
    """What every reference of the formula matches, which is the axis left after the plan
    lines every operand up."""
    has_components: bool
    """False where every reference names one component, so the formula answers one value
    the components share and the answer carries no component axis."""
    timestep_count: int
    sql: str
    """The arithmetic of one cell, over the leaf aliases."""
    aliases: frozenset[str]
    """The leaves this cell reads, which is not every leaf the plan carries: a reduction
    written inside the formula reads leaves of its own, inside cells of its own."""
    has_time: bool
    """Whether the cells of the formula itself carry a time axis. A reduction over time
    written inside the formula leaves none, however its own cells read one."""
    conditions: tuple[str, ...]
    """What each ``where`` of the formula keeps, as SQL over the leaf aliases."""
    stored: tuple[StoredLeaf, ...]
    given: tuple[GivenLeaf, ...]
    by_timestep: tuple[TimestepLeaf, ...]
    reduced: tuple[ReducedLeaf, ...]
    divisors: tuple[DivisorCheck, ...]
    weighting: tuple[float, ...]
    """What a reduction over time counts, one number per timestep."""
    weighting_name: str | None
    hours: int | None
    """How many times each value counts the hours its timestep stands for: 0 a power, 1 an
    energy, None no time dimension. A sum scales a power by ``weighting`` and leaves an
    energy as it is."""
    once: str | None = None
    """As ``ReducedLeaf.once``, for the cells of the formula itself."""
    first_timestep: int = 0
    """As ``AggregateFacts.first_timestep``."""
    coordinates: tuple[tuple[str, str], ...] = ()
    """As ``LabelFacts.coordinates``: the one label of each dimension whose measure rows
    the plan reads. Empty reads the rows that name no label."""

    def calculate_component_entries(self) -> int:
        """How many component keys and group codes the plan holds, which its memory grows
        with."""
        leaves: list[Sequence[ComponentKey]] = [
            *(leaf.components for leaf in self.stored),
            *(leaf.components for leaf in self.given),
            *(leaf.components for leaf in self.reduced),
        ]
        held = len(self.components) + sum(len(components) for components in leaves)
        if self.grouping is None:
            return held
        key_groups = sum(len(groups) for groups in self.grouping.key_groups)
        return held + len(self.grouping.codes) + key_groups


GROUPED_AGGREGATES = frozenset({"sum", "max", "min", "count", "mean"})
"""What a grouped plan combines the components of one group with. A mean takes ``sum`` and
divides by the cells the statement counted, except where the statement also reduces over
time: it then takes ``mean`` and divides here, because the mean over time of the sums is not
the mean over time of the means."""


def build_grouped_plan(
    plan: AggregatePlan,
    aggregate: str,
    codes: Sequence[int],
    count: int,
    *,
    window: tuple[int, int] | None = None,
    over_time: str | None = None,
    is_split_by_sign: bool = False,
    bucket_starts: tuple[int, ...] | None = None,
    key_groups: Sequence[Sequence[int]] = (),
) -> AggregatePlan:
    """``plan`` answering one number for each group ``codes`` names, instead of one number
    for the whole formula. ``codes`` holds one group for each component of ``plan``, or no
    group at all where the formula reads no component axis and answers one group."""
    assert plan.reduction is None, "a formula that states its own reduction answers one number"
    assert aggregate in GROUPED_AGGREGATES, "a mean takes sum and divides by the cell count"
    assert aggregate != "mean" or over_time is not None, (
        "a mean is taken here only where this statement also reduces over time"
    )
    assert len(codes) == len(plan.components), "one group for each component"
    assert plan.has_components or count == 1, "a formula with no component axis is one group"
    _validate_window(window, plan.timestep_count)
    assert over_time in (None, "sum", "mean"), "a statement reduces time by sum or by mean"
    assert over_time is None or plan.has_time, "a formula of no time axis has none to reduce"
    assert over_time is None or aggregate != "count", (
        "a count answers one row for each group already"
    )
    assert bucket_starts is None or over_time is not None, "only a reduction has buckets"
    _validate_key_groups(key_groups, count, over_time is not None)
    return replace(
        plan,
        grouping=AggregateGrouping(
            aggregate,
            tuple(codes),
            count,
            over_time,
            window,
            is_split_by_sign,
            bucket_starts,
            tuple(tuple(groups) for groups in key_groups),
        ),
    )


def _validate_key_groups(
    key_groups: Sequence[Sequence[int]], count: int, is_reduced_over_time: bool
) -> None:
    if not key_groups:
        return
    assert is_reduced_over_time, "a key group ranks a reduction over time alone"
    assert all(len(groups) == count for groups in key_groups), "a key group for each group"
    held = sorted({group for groups in key_groups for group in groups})
    assert held == list(range(count, count + len(held))), "key groups follow the groups"
    assert sum(len(set(groups)) for groups in key_groups) == len(held), "no two keys share one"


def _validate_window(window: tuple[int, int] | None, timestep_count: int) -> None:
    if window is None:
        return
    start, stop = window
    assert 0 <= start <= stop <= timestep_count, "a window lies inside the horizon"


@dataclass(frozen=True)
class _Weighting:
    name: str | None
    """None counts 1 at every timestep."""
    is_money: bool


@dataclass(frozen=True)
class _Built:
    sql: str
    hours: int | None
    weighting: _Weighting | None
    """None where the value has no time dimension."""
    has_time: bool
    aliases: frozenset[str] = frozenset()
    conditions: tuple[str, ...] = ()
    """Each ``where`` condition inside this part of the formula, which leaves a cell of it
    out."""
    once: str | None = None
    """The part of this value a mean of it divides by the number of cells rather than by
    the weighting, None where it holds no such part."""


@dataclass(frozen=True)
class _Charged:
    """The once-charged part of a value, and the leaves it reads."""

    sql: str
    aliases: frozenset[str]


@dataclass(frozen=True)
class _Reduction:
    """A reduction before its own cells are added to the plan: the name the statement
    renders, the axis it removes, the arithmetic of one of its cells, and the conditions
    that leave one of them out."""

    name: str
    over: str | None
    sql: str
    conditions: tuple[str, ...]


@dataclass(frozen=True)
class _BranchOnly:
    """The leaves one branch of a ``where`` reads and the other does not."""

    aliases: frozenset[str]


@dataclass(frozen=True)
class _InForce:
    """One enclosing ``where``: what it keeps, the leaves its condition reads, and every
    condition that decides one of its cells, its own included."""

    aliases: frozenset[str]
    conditions: tuple[str, ...]
    components: tuple[ComponentKey, ...] | None
    """The components its condition lines up on, None where it keeps no component axis.
    The plan decides which cells the branch takes over these, not over the formula's."""


@dataclass(frozen=True)
class _Entered:
    """A reduction being built, with the branches already in force outside it."""

    in_force_start: int
    removed: frozenset[str]
    is_in_reduction: bool


@dataclass(frozen=True)
class _Division:
    dividend: str
    divisor: str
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

    A reduction naming an axis answers the second shape, not the first: a mean over time
    leaves one number for each component, and one over the components leaves one for each
    timestep. The plan reads it as the value it is, and the caller reduces what is left.

    The caller has already parsed and checked the formula, so a plan assumes the shapes
    the check allows and refuses only what it cannot run in storage.
    """
    reduced = (
        isinstance(expression, Call)
        and expression.function in REDUCTIONS
        and expression.over is None
    )
    refusal = (
        find_unsupported_part(expression, facts.framework)
        if reduced
        else find_unsupported_value_part(expression, facts.framework)
    )
    if refusal is not None:
        return refusal
    if isinstance(facts, LabelFacts):
        try:
            facts = facts.build_at_labels_of(expression)
        except UnlabelledReadError as unlabelled:
            return UnsupportedPart(
                unlabelled.message, unlabelled.position, unlabelled.end, unlabelled.dimension
            )
        except ConstraintCheckError as refused:
            return UnsupportedPart(refused.message, refused.position, refused.end)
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
    found = _build_alignment(value, facts, axes)
    walk = _Walk(
        facts,
        axes,
        list(found.components),
        found.has_components,
        is_in_mean=reduction == _MEAN,
    )
    built = walk.build(value)
    walk.set_branch_only_leaves_optional()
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
        timestep_count=facts.timestep_count,
        sql=_build_counted(value, built.sql),
        aliases=built.aliases,
        has_time=built.has_time,
        conditions=tuple(walk.conditions),
        stored=tuple(walk.stored),
        given=tuple(walk.given),
        by_timestep=tuple(walk.by_timestep),
        reduced=tuple(walk.reduced),
        divisors=tuple(walk.divisors),
        weighting=_read_weighting(facts, built.weighting),
        weighting_name=None if built.weighting is None else built.weighting.name,
        hours=built.hours,
        once=built.once,
        first_timestep=facts.first_timestep,
        coordinates=facts.coordinates if isinstance(facts, LabelFacts) else (),
    )


def _has_several_types(axis: Sequence[ComponentKey]) -> bool:
    return len({key.component_type for key in axis}) > 1


@dataclass(frozen=True)
class _Alignment:
    components: list[ComponentKey]
    has_components: bool


@dataclass
class _MeasureAxes:
    """The components each measure read with no selection covers, read once for a formula
    that names the same measure twice."""

    facts: AggregateFacts
    held: dict[str, tuple[ComponentKey, ...]] = field(default_factory=dict)
    axes: dict[int, tuple[Expression, tuple[ComponentKey, ...] | None]] = field(
        default_factory=dict
    )

    def read_axis(self, node: Expression) -> tuple[ComponentKey, ...] | None:
        """``node``'s axis, read once. The node is held beside its axis, because Python
        gives a new object the id of one that has gone."""
        if id(node) not in self.axes:
            self.axes[id(node)] = (node, _read_axis(node, self.facts, self))
        return self.axes[id(node)][1]

    def read(self, measure: Measure) -> tuple[ComponentKey, ...]:
        """Every component the version holds ``measure`` for, each under its own type: a
        measure with no selection covers each type that holds it."""
        if measure.name not in self.held:
            self.held[measure.name] = tuple(
                ComponentKey(name, component_type)
                for component_type, name in self.facts.list_measure_components(measure)
            )
        return self.held[measure.name]


def _build_alignment(root: Expression, facts: AggregateFacts, axes: _MeasureAxes) -> _Alignment:
    """The components the answer names, which is the axis left after every operand lines up.

    Each operation lines up on its own, and reads its key from its two sides alone: the
    component type and the name together where one side holds rows of several types, and
    the name alone otherwise. A formula can therefore pair by type and name in one
    operation and by name alone in the next.
    """
    components = axes.read_axis(root)
    if components is None:
        return _Alignment([], False)
    return _Alignment(list(components), True)


def _read_axis(
    node: Expression, facts: AggregateFacts, axes: _MeasureAxes
) -> tuple[ComponentKey, ...] | None:
    """The components ``node`` answers a value for. None where it keeps no component
    dimension, which an empty tuple does not say: that is a dimension no component is left
    in."""
    match node:
        case Quantity() | Selection():
            return _read_reference_axis(node, facts)
        case Negation(operand=operand) | LogicalNot(operand=operand):
            return axes.read_axis(operand)
        case Operation() | Comparison() | LogicalOperation():
            left = axes.read_axis(node.left)
            return _build_aligned_axis(left, axes.read_axis(node.right))
        case Call():
            return _read_call_axis(node, facts, axes)
        case _:
            return None


def _read_reference_axis(
    node: Quantity | Selection, facts: AggregateFacts
) -> tuple[ComponentKey, ...] | None:
    """A reference naming one component keeps no component dimension, so every component
    of the answer reads the same value."""
    if is_one_name(node.filters):
        return None
    return tuple(ComponentKey(name, node.component_type) for name in facts.list_matches(node))


def _read_call_axis(
    node: Call, facts: AggregateFacts, axes: _MeasureAxes
) -> tuple[ComponentKey, ...] | None:
    """A reduction over the components, or over both axes, leaves one value the components
    around it share, so it names none of its own."""
    if node.function in INNER_REDUCTIONS:
        return axes.read_axis(node.arguments[0]) if node.over == TIME else None
    if is_measure(facts.framework, node.function):
        return _read_measure_call_axis(node, facts, axes)
    if _is_built_in(facts.framework, node.function):
        return _read_built_in_axis(node, facts, axes)
    return _build_all_aligned_axis([axes.read_axis(argument) for argument in node.arguments])


def _read_measure_call_axis(
    node: Call, facts: AggregateFacts, axes: _MeasureAxes
) -> tuple[ComponentKey, ...] | None:
    """A measure with no selection covers each component type that holds it, so its rows
    carry the type beside the name."""
    selection = next(iter(node.arguments), None)
    if isinstance(selection, Selection):
        return _read_reference_axis(selection, facts)
    measure = facts.framework.find_measure(node.function)
    assert measure is not None, "is_measure answered for this name"
    return axes.read(measure)


def _read_built_in_axis(
    node: Call, facts: AggregateFacts, axes: _MeasureAxes
) -> tuple[ComponentKey, ...] | None:
    """A built-in of several types stacks one part's rows under the next, so it covers
    every part's components rather than the components the parts share."""
    selection = next(iter(node.arguments), None)
    if isinstance(selection, Selection) and is_one_name(selection.filters):
        return None
    formula = find_formula(facts.framework, node.function)
    assert formula is not None, "the gate refuses a call of anything else"
    if formula.is_generic:
        return _read_generic_axis(node, facts, axes)
    expansions = list_built_in_expansions(facts.framework, node)
    return _build_stacked_axis([axes.read_axis(held) for held in expansions])


def _read_generic_axis(
    node: Call, facts: AggregateFacts, axes: _MeasureAxes
) -> tuple[ComponentKey, ...] | None:
    """A generic built-in is a quotient of two measures, so it covers the components both
    of them hold."""
    selection = next(iter(node.arguments), None)
    assert selection is None or isinstance(selection, Selection)
    read = (SUPPLY, OPTIMAL_CAPACITY) if node.function == CAPACITY_FACTOR else (REVENUE, SUPPLY)
    return _build_all_aligned_axis(
        [_read_axis(_build_measure_call(name, selection, node), facts, axes) for name in read]
    )


def _build_aligned_axis(
    left: tuple[ComponentKey, ...] | None, right: tuple[ComponentKey, ...] | None
) -> tuple[ComponentKey, ...] | None:
    """One operation's components: the ones both sides hold, named as the left side names
    them. A side with no component dimension leaves the other side's as they are."""
    if left is None or right is None:
        return right if left is None else left
    return _build_shared_axis([left, right])


def _build_all_aligned_axis(
    parts: Sequence[tuple[ComponentKey, ...] | None],
) -> tuple[ComponentKey, ...] | None:
    named = [part for part in parts if part is not None]
    return _build_shared_axis(named) if named else None


def _build_stacked_axis(
    parts: Sequence[tuple[ComponentKey, ...] | None],
) -> tuple[ComponentKey, ...] | None:
    named = [part for part in parts if part is not None]
    return tuple(key for part in named for key in part) if named else None


def _build_shared_axis(named: Sequence[Sequence[ComponentKey]]) -> tuple[ComponentKey, ...]:
    """The key is the component type and the name together where one side holds rows of
    several types, and the name alone otherwise."""
    is_typed = any(_has_several_types(part) for part in named)
    return tuple(_build_shared(named, is_typed=is_typed))


def _is_built_in(framework: Framework, function: str) -> bool:
    """A built-in is declared but is not a measure: the framework works it out from the
    measures it reads."""
    return find_declared(framework, function) is not None and not is_measure(framework, function)


_Leaf = TypeVar("_Leaf", StoredLeaf, GivenLeaf, TimestepLeaf, ReducedLeaf)
_JoinedLeaf = TypeVar("_JoinedLeaf", StoredLeaf, GivenLeaf, TimestepLeaf, ReducedLeaf)


def _build_optional(leaf: _JoinedLeaf, optional: frozenset[str]) -> _JoinedLeaf:
    return replace(leaf, is_optional=True) if leaf.alias in optional else leaf


def _list_component_types(components: Sequence[ComponentKey]) -> list[str]:
    """Each component type the components name, in the order they first name it."""
    return list(dict.fromkeys(key.component_type for key in components))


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
        once=chosen.once,
    )


def _build_either_where(condition: _Built, chosen: _Built, otherwise: _Built) -> _Built:
    """A ``where`` with its own otherwise value: every cell the condition holds a value
    for answers, one branch or the other, so nothing is left out."""
    hours = calculate_hours(Operator.ADD, chosen.hours, otherwise.hours)
    has_branch_time = chosen.has_time or otherwise.has_time
    return _Built(
        _build_case(condition.sql, chosen.sql, otherwise.sql),
        condition.hours if hours is None else hours,
        # As in a where with no otherwise value: a branch over time keeps its own
        # weighting, even one that has no name and counts 1 at every timestep.
        _build_combined_weighting(chosen.weighting, otherwise.weighting)
        if has_branch_time
        else condition.weighting,
        has_time=condition.has_time or chosen.has_time or otherwise.has_time,
        aliases=condition.aliases | chosen.aliases | otherwise.aliases,
        conditions=_build_joined_conditions(
            condition.conditions,
            _build_scoped_conditions(chosen.conditions, (condition.sql, *condition.conditions)),
            _build_scoped_conditions(
                otherwise.conditions, (f"NOT ({condition.sql})", *condition.conditions)
            ),
        ),
        once=_build_either_once(condition, chosen, otherwise),
    )


def _build_scoped_conditions(conditions: Sequence[str], held: Sequence[str]) -> tuple[str, ...]:
    """Each condition of one branch, in force only in the cells ``held`` gives that branch."""
    return tuple(f"(NOT ({' AND '.join(held)}) OR {condition})" for condition in conditions)


def _build_stacked_targets(
    stacked: tuple[ComponentKey, ...],
    components: Sequence[ComponentKey],
    targets: Sequence[str | None],
) -> tuple[tuple[ComponentKey, ...], list[str | None]]:
    """Every stacked row, and what each one reads: its own target where the row is one of
    ``components``, and nothing on another type's row."""
    reached = dict(zip(components, targets, strict=True))
    return stacked, [reached.get(key) for key in stacked]


def _build_row(
    values: npt.NDArray[np.float64], is_held: npt.NDArray[np.bool_]
) -> tuple[float | None, ...]:
    """One row of a grid as plain numbers, None where the cell holds none."""
    return tuple(
        float(value) if held else None for value, held in zip(values, is_held, strict=True)
    )


def _read_weighting(facts: AggregateFacts, weighting: _Weighting | None) -> tuple[float, ...]:
    name = None if weighting is None else weighting.name
    return tuple(float(number) for number in facts.build_snapshot_weighting(name))


def _build_shared(
    matched: Sequence[Sequence[ComponentKey]], *, is_typed: bool
) -> list[ComponentKey]:
    """The components every one of ``matched`` holds, in the first one's order, paired by
    name alone unless one of them reads several types."""
    keys = [[_build_row_key(key, is_typed=is_typed) for key in part] for part in matched]
    shared = set(keys[0]).intersection(*keys[1:])
    return [key for key, row in zip(matched[0], keys[0], strict=True) if row in shared]


def _build_row_key(key: ComponentKey, *, is_typed: bool) -> ComponentKey | str:
    return key if is_typed else key.name


@dataclass
class _Walk:
    facts: AggregateFacts
    axes: _MeasureAxes
    components: list[ComponentKey]
    has_components: bool
    is_in_mean: bool = False
    component_type: str | None = None
    """The one component type every row of the node being built carries, None where its
    rows carry several. A measure with no selection reads only that type."""
    stored: list[StoredLeaf] = field(default_factory=list)
    given: list[GivenLeaf] = field(default_factory=list)
    by_timestep: list[TimestepLeaf] = field(default_factory=list)
    reduced: list[ReducedLeaf] = field(default_factory=list)
    divisors: list[DivisorCheck] = field(default_factory=list)
    conditions: list[str] = field(default_factory=list)
    in_force: list[_InForce] = field(default_factory=list)
    in_force_floor: int = 0
    """How many of ``in_force`` enclose the reduction being built. They decide which of
    its divisions refuse, but leave none of its own cells out."""
    is_in_reduction: bool = False
    entered: list[_Entered] = field(default_factory=list)
    """The reductions being built, outermost first."""
    stacked: tuple[ComponentKey, ...] | None = None
    """The rows of every type a built-in of several types stacks, while one type's part of
    it is built. Each leaf of that part covers all of them and holds no value for another
    type's row, so the statement names each row by its type and its name."""
    reads: set[str] = field(default_factory=set)
    """Every leaf the statement joins one value per component from, which is every leaf
    that may be read on the left."""
    branch_only: list[_BranchOnly] = field(default_factory=list)

    def build(self, node: Expression) -> _Built:
        held = self.component_type
        self.component_type = self._build_component_type_in_force(node)
        try:
            return self._build_node(node)
        finally:
            self.component_type = held

    def _build_component_type_in_force(self, node: Expression) -> str | None:
        """The one component type every row of ``node`` carries, or the type already in
        force where its rows carry several. A measure with no selection then reads only the
        rows the formula around it keeps, which are the rows of the type in force."""
        types = {key.component_type for key in self.axes.read_axis(node) or ()}
        return types.pop() if len(types) == 1 else self.component_type

    def _build_node(self, node: Expression) -> _Built:
        match node:
            case Number(value=value):
                return _Built(self._encode_number(value), None, None, has_time=False)
            case Negation(operand=operand):
                built = self.build(operand)
                once = None if built.once is None else f"-({built.once})"
                return replace(_build_with_sql(built, f"-({built.sql})"), once=once)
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
            self._add_divisor(_Division(left.sql, right.sql, aliases, conditions), node)
        hours = calculate_hours(node.operator, left.hours, right.hours)
        return _Built(
            f"({left.sql} {node.operator.value} {right.sql})",
            hours,
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=left.has_time or right.has_time,
            aliases=aliases,
            conditions=conditions,
            once=_build_combined_once(node.operator, left, right)
            if hours == _ENERGY_HOURS
            else None,
        )

    def _add_divisor(self, division: _Division, node: Operation) -> None:
        inside = self.in_force[self.in_force_floor :]
        covered = division.aliases.union(*(held.aliases for held in inside))
        self.divisors.append(
            DivisorCheck(
                f"divisor_{len(self.divisors)}",
                division.dividend,
                division.divisor,
                covered,
                self._build_covered_components(covered),
                _build_joined_conditions(
                    tuple(held for force in inside for held in force.conditions),
                    division.conditions,
                ),
                node.position,
                node.operator_end,
                is_in_reduction=self.is_in_reduction,
                selections=self._list_selections(),
            )
        )

    def _list_selections(self) -> tuple[DivisorSelection, ...]:
        """The branches around the reductions, grouped by the outermost reduction each one
        holds, because that reduction's outside is where the branch's cells lie."""
        by_reduction: dict[int, list[_InForce]] = {}
        for position, force in enumerate(self.in_force[: self.in_force_floor]):
            outermost = next(
                index
                for index, entered in enumerate(self.entered)
                if entered.in_force_start > position
            )
            by_reduction.setdefault(outermost, []).append(force)
        return tuple(
            _build_selection(self.entered[index:], forces) for index, forces in by_reduction.items()
        )

    def _build_covered_components(self, aliases: frozenset[str]) -> tuple[ComponentKey, ...] | None:
        """A leaf matching no component keeps its empty list here, so the division covers
        nothing and its check reads nothing. A division that reads no leaf of one value per
        component has no component axis of its own, so the formula's components, which may
        be none, do not hide its zero."""
        if not self.has_components:
            return None
        leaves: list[StoredLeaf | GivenLeaf | ReducedLeaf] = [
            *self.stored,
            *self.given,
            *(leaf for leaf in self.reduced if leaf.is_by_component and leaf.has_components),
        ]
        matched = [leaf.components for leaf in leaves if leaf.alias in aliases]
        if matched:
            return _build_shared_axis(matched)
        if any(leaf.alias in aliases for leaf in self.reduced if leaf.is_by_component):
            return tuple(self.components)
        return None

    def _build_condition(self, node: Condition) -> _Built:
        if isinstance(node, LogicalNot):
            built = self.build(node.operand)
            return _build_with_sql(built, f"(NOT {built.sql})")
        left, right = self.build(node.left), self.build(node.right)
        sql = (
            _build_compared(node.comparator, left.sql, right.sql)
            if isinstance(node, Comparison)
            else _build_joined_logic(node.operator, left.sql, right.sql)
        )
        has_time = left.has_time or right.has_time
        return _Built(
            sql,
            POWER_HOURS if has_time else None,
            _build_combined_weighting(left.weighting, right.weighting),
            has_time=has_time,
            aliases=left.aliases | right.aliases,
            conditions=_build_joined_conditions(left.conditions, right.conditions),
        )

    def _build_call(self, node: Call) -> _Built:
        if node.function == _OBJECTIVE:
            return self._build_given_number(self.facts.objective)
        if node.function == _TOTAL_TIMESTEP_WEIGHT:
            return self._build_given_number(self._calculate_total_timestep_weight())
        if node.function == _ABSOLUTE:
            built = self.build(node.arguments[0])
            once = None if built.once is None else f"(sign({built.sql}) * {built.once})"
            return replace(_build_with_sql(built, f"abs({built.sql})"), once=once)
        if node.function == _WHERE:
            return self._build_where(node)
        if node.function in INNER_REDUCTIONS:
            return self._build_reduced(node)
        if is_measure(self.facts.framework, node.function):
            return self._build_measure(node)
        return self._build_built_in(node)

    def _build_reduced(self, node: Call) -> _Built:
        """A reduction written inside the formula reads cells of its own, over its own
        component axis, and answers one value for each component, each timestep, or the
        whole version. The conditions a ``where`` inside it states leave out its own cells
        alone, so they travel with it and not with the formula around it."""
        value = node.arguments[0]
        inner = self._build_inner_alignment(value, node)
        built, conditions = self._build_inside(value, inner, node)
        self._validate_reduced_sum(node, built)
        reduction = _Reduction(
            node.function,
            _find_removed_axis(node.over, built, inner),
            _build_counted(value, built.sql),
            (*conditions, *_build_counting_conditions(node, value, built.sql)),
        )
        return self._add_reduced(
            reduction, inner, built, self._build_reduced_once(reduction, built)
        )

    def _build_inner_alignment(self, value: Expression, node: Call | None) -> _Alignment:
        """A reduction that keeps the component axis keeps the type in force, so a measure
        with no selection reads only that type's rows."""
        inner = _build_alignment(value, self.facts, self.axes)
        if self.component_type is None or COMPONENTS in _list_removed_axes(node):
            return inner
        kept = [key for key in inner.components if key.component_type == self.component_type]
        return _Alignment(kept, inner.has_components) if kept else inner

    def _build_reduced_once(self, reduction: _Reduction, built: _Built) -> str | None:
        """What each cell of this reduction charges once. A reduction that removes the time
        axis answers a plain number with the charge already inside it, so it reads none. A
        mean that removes the time axis splits the part out of its own answer, and a
        reduction over the components carries a part on to the cells around it.

        It reads the axis the reduction removes of the value it found, not the axis the
        formula writes, because the two differ for a value with no time axis."""
        if built.once is None:
            return None
        if _is_collapsing_mean(reduction.name, reduction.over):
            return built.once
        if _holds_a_once_charged_part(reduction.name, reduction.over):
            return built.once
        return None

    def _add_reduced(
        self, reduction: _Reduction, inner: _Alignment, built: _Built, once: str | None = None
    ) -> _Built:
        leaf = ReducedLeaf(
            alias=f"reduced_{len(self.reduced)}",
            reduction=reduction.name,
            over=reduction.over,
            sql=reduction.sql,
            conditions=reduction.conditions,
            aliases=built.aliases,
            components=tuple(inner.components),
            has_components=inner.has_components,
            has_time=built.has_time,
            weighting=_read_weighting(self.facts, built.weighting),
            hours=built.hours,
            once=once,
        )
        alias = _add_once(self.reduced, leaf)
        if reduction.over == COMPONENTS:
            return _Built(
                alias,
                built.hours,
                built.weighting,
                has_time=True,
                aliases=frozenset({alias}),
                once=None if once is None else build_reduced_once_column(alias),
            )
        return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))

    def _build_inside(
        self, value: Expression, inner: _Alignment, node: Call | None = None
    ) -> tuple[_Built, tuple[str, ...]]:
        self.entered.append(
            _Entered(len(self.in_force), _list_removed_axes(node), self.is_in_reduction)
        )
        try:
            return self._build_inside_axis(value, inner, node)
        finally:
            self.entered.pop()

    def _build_inside_axis(
        self, value: Expression, inner: _Alignment, node: Call | None
    ) -> tuple[_Built, tuple[str, ...]]:
        """``value`` built over ``inner``'s own component axis, with the conditions it
        states. The leaves stay in the plan's one list, so two reductions that read the
        same value read one leaf. A branch around the reduction keeps none of its cells
        out, because the reduction reads every cell whichever branch answers."""
        held = self.components, self.has_components, self.conditions, self.in_force_floor
        was_in_mean, was_typed, was_reduced = (
            self.is_in_mean,
            self.component_type,
            self.is_in_reduction,
        )
        if COMPONENTS in _list_removed_axes(node):
            self.component_type = None
        self.components = inner.components
        self.has_components = inner.has_components
        self.conditions, self.in_force_floor = [], len(self.in_force)
        self.is_in_reduction = True
        self.is_in_mean = was_in_mean or (
            node is not None and _is_collapsing_mean(node.function, node.over)
        )
        try:
            return self.build(value), tuple(self.conditions)
        finally:
            self.components, self.has_components, self.conditions, self.in_force_floor = held
            self.is_in_mean, self.component_type, self.is_in_reduction = (
                was_in_mean,
                was_typed,
                was_reduced,
            )

    def _validate_reduced_sum(self, node: Call, built: _Built) -> None:
        if node.function == "sum" and node.over != COMPONENTS and built.hours not in _SUM_HOURS:
            raise _RefusedError(
                UnsupportedPart(
                    f"a sum of a value counting its hours {built.hours} times is neither a "
                    "power nor an energy",
                    node.position,
                    node.end,
                )
            )

    def _build_built_in(self, node: Call) -> _Built:
        """A built-in is worked out from other values, so the plan reads its own formula
        with the call's selection in place of each ``{components}``."""
        formula = find_formula(self.facts.framework, node.function)
        assert formula is not None, "the gate refuses a call of anything else"
        if formula.is_generic:
            return self._build_generic(formula.name, node)
        expansions = self._list_expansions_in_force(node)
        built = (
            self.build(expansions[0])
            if len(expansions) == 1
            else self._build_stacked(expansions, node)
        )
        if not formula.is_energy or not built.has_time:
            return built
        return self._build_energy(built)

    def _list_expansions_in_force(self, node: Call) -> list[Expression]:
        """Only the part of the type in force, where one is. The formula around the
        built-in keeps only that type's rows, which an operation that pairs by name alone
        then names as its other side's rows."""
        expansions = list_built_in_expansions(self.facts.framework, node)
        if self.component_type is None or len(expansions) == 1:
            return expansions
        kept = [
            expansion
            for expansion in expansions
            if _list_component_types(self.axes.read_axis(expansion) or ()) == [self.component_type]
        ]
        return kept or expansions

    def _build_stacked(self, expansions: Sequence[Expression], node: Call) -> _Built:
        """Each type's part of a built-in, on its own rows. A row reads the one part its
        type answers, and every leaf is read on the left, so a part holds no cell on
        another type's row and takes none away from it."""
        stacked = self.axes.read_axis(node)
        assert stacked is not None, "a built-in of several types has a component axis"
        held = self.stacked
        self.stacked = stacked
        try:
            parts = [self.build(expansion) for expansion in expansions]
        finally:
            self.stacked = held
        fallbacks = self._list_fallback_aliases()
        self.branch_only.extend(_BranchOnly(part.aliases - fallbacks) for part in parts)
        return _Built(
            f"coalesce({', '.join(part.sql for part in parts)})",
            parts[0].hours,
            parts[0].weighting,
            has_time=any(part.has_time for part in parts),
            aliases=frozenset().union(*(part.aliases for part in parts)),
            conditions=_build_joined_conditions(*(part.conditions for part in parts)),
        )

    def _build_generic(self, name: str, node: Call) -> _Built:
        """A generic built-in is a quotient the core works out rather than the language: a
        zero divisor is a gap, and so is a component that holds no number of a measure it
        reads, where the language refuses the first and reads the second as 0."""
        selection = next(iter(node.arguments), None)
        assert selection is None or isinstance(selection, Selection)
        if selection is not None and is_one_name(selection.filters):
            return self._build_one_name_generic(name, selection, node)
        if name == CAPACITY_FACTOR:
            dividend = self._build_measure_total(SUPPLY, selection, node)
            divisor = self._build_supplied_capacity(selection, node)
        else:
            dividend = self._build_measure_total(REVENUE, selection, node)
            divisor = self._build_measure_total(SUPPLY, selection, node)
        return self._build_generic_ratio(dividend, divisor)

    def _build_one_name_generic(self, name: str, selection: Selection, node: Call) -> _Built:
        """A generic built-in of one named component answers one number that every
        component of the answer reads, as a measure of one named component does."""
        supplied = self._read_measure_total(SUPPLY, selection)
        if name == CAPACITY_FACTOR:
            divided = _calculate_generic(supplied, self._read_supplied_capacity(selection))
        else:
            divided = _calculate_generic(self._read_measure_total(REVENUE, selection), supplied)
        return self._build_given_number(divided)

    def _read_measure_total(self, name: str, selection: Selection) -> float | None:
        """One named component's measure added up over the horizon, None where that
        component holds no number of it."""
        cells = self._read_one_name_cells(name, selection)
        if cells is None or not cells.is_held[0].any():
            return None
        return float(cells.values[0][cells.is_held[0]].sum())

    def _read_supplied_capacity(self, selection: Selection) -> float | None:
        cells = self._read_one_name_cells(OPTIMAL_CAPACITY, selection)
        if cells is None or not cells.is_held[0][0]:
            return None
        return float(cells.values[0][0]) * self._calculate_total_timestep_weight()

    def _read_one_name_cells(self, name: str, selection: Selection) -> Cells | None:
        """The one row the selection names, None where no component holds that name."""
        measure = self.facts.framework.find_measure(name)
        assert measure is not None, "the gate refuses a generic built-in no framework feeds"
        cells = self.facts.read_measure(measure, selection)
        return None if len(cells.values) != 1 else cells

    def _build_measure_total(self, name: str, selection: Selection | None, node: Call) -> _Built:
        """One measure added up over the horizon, a component that holds no number of it a
        gap."""
        call = _build_measure_call(name, selection, node)
        inner = self._build_inner_alignment(call, None)
        built, conditions = self._build_inside(call, inner)
        return self._add_reduced(
            _Reduction(MEASURE_TOTAL, TIME, built.sql, conditions), inner, built
        )

    def _build_supplied_capacity(self, selection: Selection | None, node: Call) -> _Built:
        """What the optimal capacity could supply over the whole horizon."""
        capacity = self._build_measure(_build_measure_call(OPTIMAL_CAPACITY, selection, node))
        weight = self._encode_number(self._calculate_total_timestep_weight())
        return _build_with_sql(capacity, f"({capacity.sql} * {weight})")

    def _build_generic_ratio(self, dividend: _Built, divisor: _Built) -> _Built:
        """A zero divisor leaves the cell out, where a quotient in the language refuses
        the formula."""
        held = f"({divisor.sql}) <> 0"
        self._add_condition(held)
        return _Built(
            f"({dividend.sql} / nullif({divisor.sql}, 0))",
            None,
            None,
            has_time=False,
            aliases=dividend.aliases | divisor.aliases,
            conditions=_build_joined_conditions(dividend.conditions, divisor.conditions, (held,)),
        )

    def _build_energy(self, built: _Built) -> _Built:
        """An energy built-in answers a power in each timestep, so it counts the hours its
        timestep stands for, as a stored energy already does."""
        weighting = self._build_weighting(is_money=False)
        numbers = self.facts.build_snapshot_weighting(weighting.name)
        alias = self._add_by_timestep(tuple(float(number) for number in numbers))
        return _Built(
            f"({built.sql} * {alias})",
            _ENERGY_HOURS,
            weighting,
            has_time=True,
            aliases=built.aliases | {alias},
            conditions=built.conditions,
        )

    def _calculate_total_timestep_weight(self) -> float:
        name = self.facts.energy_weighting_name
        return float(self.facts.build_snapshot_weighting(name).sum())

    def _build_given_number(self, value: float | None) -> _Built:
        """One number of the whole version, read before the statement runs, or a gap where
        the version holds none."""
        if value is None:
            return _Built(_GAP, None, None, has_time=False)
        return _Built(self._encode_number(value), None, None, has_time=False)

    def _build_where(self, node: Call) -> _Built:
        condition = self.build(node.arguments[0])
        held = _build_joined_conditions((condition.sql,), condition.conditions)
        components = self.axes.read_axis(node.arguments[0])
        if len(node.arguments) == _WHERE_ARGUMENTS:
            self._add_condition(condition.sql)
            chosen = self._build_branch(
                node.arguments[1], _InForce(condition.aliases, held, components)
            )
            return _build_chosen_where(condition, chosen, held)
        chosen = self._build_branch(
            node.arguments[1], _InForce(condition.aliases, held, components)
        )
        unheld = _build_joined_conditions((f"NOT ({condition.sql})",), condition.conditions)
        otherwise = self._build_branch(
            node.arguments[2], _InForce(condition.aliases, unheld, components)
        )
        self._record_branch_only(condition, chosen, otherwise, node)
        return _build_either_where(condition, chosen, otherwise)

    def _add_condition(self, sql: str) -> None:
        """A condition that leaves a cell out of the whole formula. Inside the value of an
        enclosing ``where`` it leaves out only the cells that branch answers, so the cells
        the other branch answers keep their value."""
        held = tuple(
            condition
            for force in self.in_force[self.in_force_floor :]
            for condition in force.conditions
        )
        if not held:
            self.conditions.append(sql)
            return
        self.conditions.extend(_build_scoped_conditions((sql,), held))

    def _build_branch(self, node: Expression, force: _InForce) -> _Built:
        self.in_force.append(force)
        try:
            return self.build(node)
        finally:
            self.in_force.pop()

    def _record_branch_only(
        self, condition: _Built, chosen: _Built, otherwise: _Built, node: Call
    ) -> None:
        """One aggregate reads a cell only where every value the cell names is held, so a
        value one branch alone reads would take the cell away from the other branch too.
        The leaf is read on the left instead, which leaves the cell standing, and the
        branch that reads it holds no value there."""
        joined = condition.aliases | self._list_fallback_aliases()
        kept, outside = chosen.aliases - joined, otherwise.aliases - joined
        if kept == outside:
            return
        for aliases in (kept - outside, outside - kept):
            if aliases:
                self.branch_only.append(_BranchOnly(aliases))

    def _list_fallback_aliases(self) -> frozenset[str]:
        """A fallback is read inside its own leaf's rows, not joined beside them, so it
        takes no cell away and a branch reading one alone changes nothing."""
        return frozenset(leaf.alias for leaf in self.given if leaf.is_fallback)

    def set_branch_only_leaves_optional(self) -> None:
        optional = self._build_optional_aliases()
        self.stored[:] = [_build_optional(leaf, optional) for leaf in self.stored]
        self.given[:] = [_build_optional(leaf, optional) for leaf in self.given]
        self.by_timestep[:] = [_build_optional(leaf, optional) for leaf in self.by_timestep]
        self.reduced[:] = [_build_optional(leaf, optional) for leaf in self.reduced]

    def _build_optional_aliases(self) -> frozenset[str]:
        """Every leaf a ``where`` reads in one branch alone. Every kind of leaf can be made
        optional, so no shape of ``where`` is refused here."""
        return frozenset(alias for held in self.branch_only for alias in held.aliases)

    def _build_measure(self, node: Call) -> _Built:
        measure = find_declared(self.facts.framework, node.function)
        assert measure is not None, "the subset refuses every other function"
        selection = node.arguments[0] if node.arguments else None
        assert selection is None or isinstance(selection, Selection)
        if selection is not None and is_one_name(selection.filters):
            return self._build_one_name_measure(measure, selection, node)
        component_type, components = self._read_measure_axis(measure, selection)
        alias = self._add_stored(
            StoredLeaf(
                self._build_stored_alias(),
                component_type,
                measure.name,
                components,
                is_measure=True,
                is_over_time=measure.is_over_time,
                is_selected=selection is not None,
            )
        )
        built = self._build_measure_cell(measure, alias)
        if not measure.once_charges or not self.is_in_mean:
            return built
        charged = self._build_once_charges(measure.once_charges, components)
        if charged is None:
            return built
        return replace(built, once=charged.sql, aliases=built.aliases | charged.aliases)

    def _build_once_charges(
        self, charges: tuple[OnceCharge, ...], components: tuple[ComponentKey, ...]
    ) -> _Charged | None:
        """What each cell of the measure charges once: each event the version counts, times
        what it charges for one. A measure several component types hold adds a part for each
        type that declares such a pair, and a component of another type charges 0. None
        where no type declares one."""
        built = [
            self._build_once_charge(component_type, charge, components)
            for component_type in _list_component_types(components)
            for charge in charges
        ]
        held = [part for part in built if part is not None]
        if not held:
            return None
        return _Charged(
            f"({' + '.join(part.sql for part in held)})",
            frozenset().union(*(part.aliases for part in held)),
        )

    def _build_once_charge(
        self, component_type: str, charge: OnceCharge, components: tuple[ComponentKey, ...]
    ) -> _Charged | None:
        read = self._find_charge_attributes(component_type, charge)
        if read is None:
            return None
        event, cost = (self._add_optional(component_type, held, components) for held in read)
        return _Charged(f"({event.sql} * {cost.sql})", event.aliases | cost.aliases)

    def _find_charge_attributes(
        self, component_type: str, charge: OnceCharge
    ) -> tuple[str, str] | None:
        """The attributes a charge reads, each a variable's solved value where it has one.
        None where the type declares either of them not."""
        event, cost = (find_solved_attribute(self.facts, component_type, held) for held in charge)
        if any(self.facts.find_attribute(component_type, held) is None for held in (event, cost)):
            return None
        return event, cost

    def _add_optional(
        self, component_type: str, attribute: str, components: tuple[ComponentKey, ...]
    ) -> _Charged:
        """A value that reads 0 where the version holds none, rather than taking the cell
        away: a component that never starts up still holds its other costs."""
        facts = self.facts.find_attribute(component_type, attribute)
        assert facts is not None, "the caller has read the declaration"
        names = [key.name if key.component_type == component_type else None for key in components]
        numbers = self._read_given_numbers(component_type, attribute, names)
        if not facts.is_over_time:
            leaf = GivenLeaf(f"given_{len(self.given)}", components, numbers, is_optional=True)
            alias = _add_once(self.given, leaf)
            return _Charged(f"coalesce({alias}, 0.0)", frozenset({alias}))
        fallback = _add_once(
            self.given,
            GivenLeaf(
                f"fallback_{len(self.given)}",
                components,
                numbers,
                is_optional=True,
                is_fallback=True,
            ),
        )
        alias = self._add_stored(
            self._build_at_labels(
                StoredLeaf(
                    self._build_stored_alias(),
                    component_type,
                    attribute,
                    components,
                    is_measure=False,
                    is_over_time=True,
                    is_optional=True,
                    fallback=fallback,
                ),
                names,
            )
        )
        return _Charged(f"coalesce({alias}, 0.0)", frozenset({alias, fallback}))

    def _read_measure_axis(
        self, measure: Measure, selection: Selection | None
    ) -> tuple[str | None, tuple[ComponentKey, ...]]:
        """The type the leaf reads under, None where its components name several, and the
        components themselves."""
        if selection is not None:
            component_type = selection.component_type
            return component_type, tuple(
                ComponentKey(name, component_type) for name in self.facts.list_matches(selection)
            )
        components = self.axes.read(measure)
        if self.component_type is not None:
            held = self.component_type
            return held, tuple(key for key in components if key.component_type == held)
        types = {key.component_type for key in components}
        return (types.pop() if len(types) == 1 else None), components

    def _build_measure_cell(self, measure: Measure, alias: str) -> _Built:
        if not measure.is_over_time:
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        weighting = self._build_weighting(is_money=measure.is_money)
        return _Built(alias, _ENERGY_HOURS, weighting, has_time=True, aliases=frozenset({alias}))

    def _build_one_name_measure(self, measure: Measure, selection: Selection, node: Call) -> _Built:
        """A measure of one named component answers without the component dimension, so
        every component of the answer reads the same number. A name no component holds
        makes every cell a gap."""
        cells = self.facts.read_measure(measure, selection)
        if len(cells.values) != 1:
            return self._build_missing_measure(measure)
        numbers = _build_row(cells.values[0], cells.is_held[0])
        if not measure.is_over_time:
            return self._build_given_number(numbers[0])
        built = self._build_measure_cell(measure, self._add_by_timestep(numbers))
        if not measure.once_charges or not self.is_in_mean:
            return built
        assert cells.components is not None, "a read under a selection names its one row"
        charged = self._build_one_name_charges(
            measure.once_charges, selection.component_type, cells.components[0]
        )
        if charged is None:
            return built
        return replace(built, once=charged.sql, aliases=built.aliases | charged.aliases)

    def _build_missing_measure(self, measure: Measure) -> _Built:
        if not measure.is_over_time:
            return self._build_given_number(None)
        gaps = self._add_by_timestep((None,) * self.facts.timestep_count)
        return self._build_measure_cell(measure, gaps)

    def _build_one_name_charges(
        self, charges: tuple[OnceCharge, ...], component_type: str, name: str
    ) -> _Charged | None:
        """What each cell of one named component's measure charges once. The measure has
        no component dimension here, so its charge is one number per timestep too."""
        charged = [self._read_one_name_charge(component_type, name, charge) for charge in charges]
        held = [row for row in charged if row is not None]
        if not held:
            return None
        alias = self._add_by_timestep(tuple(sum(step) for step in zip(*held, strict=True)))
        return _Charged(f"coalesce({alias}, 0.0)", frozenset({alias}))

    def _read_one_name_charge(
        self, component_type: str, name: str, charge: OnceCharge
    ) -> tuple[float, ...] | None:
        """One component's events of a kind at each timestep, times what it charges for
        one. None where the type declares no such pair."""
        read = self._find_charge_attributes(component_type, charge)
        if read is None:
            return None
        counted, cost = (self._read_one_name_numbers(component_type, name, held) for held in read)
        return tuple(event * charged for event, charged in zip(counted, cost, strict=True))

    def _read_one_name_numbers(
        self, component_type: str, name: str, attribute: str
    ) -> tuple[float, ...]:
        """One component's attribute as a number for each timestep, 0 where it holds none:
        a component that never starts up still holds its other costs."""
        facts = self.facts.find_attribute(component_type, attribute)
        assert facts is not None, "the caller has read the declaration"
        values, is_held = self.facts.read_values(
            component_type, attribute, [name], facts.is_over_time
        )
        row = tuple(
            0.0 if number is None else number for number in _build_row(values[0], is_held[0])
        )
        return row if facts.is_over_time else row * self.facts.timestep_count

    def _build_quantity(self, node: Quantity) -> _Built:
        if is_one_name(node.filters):
            return self._build_one_name_quantity(node)
        names = tuple(self.facts.list_matches(node))
        components = tuple(ComponentKey(name, node.component_type) for name in names)
        owner, targets = self._read_targets(node, names)
        if self.stacked is not None:
            components, targets = _build_stacked_targets(self.stacked, components, targets)
        attribute = find_solved_attribute(self.facts, owner, node.attribute)
        facts = self.facts.find_attribute(owner, attribute)
        assert facts is not None, "the check refuses an attribute the type does not declare"
        if not facts.is_over_time:
            alias = self._add_given(owner, attribute, targets, components)
            return _Built(alias, None, None, has_time=False, aliases=frozenset({alias}))
        fallback = self._add_fallback(owner, attribute, targets, components)
        alias = self._add_stored(
            self._build_at_labels(
                StoredLeaf(
                    self._build_stored_alias(),
                    owner,
                    attribute,
                    components,
                    is_measure=False,
                    is_over_time=True,
                    fallback=fallback,
                    targets=None if node.step is None else tuple(targets),
                ),
                targets,
            )
        )
        weighting = self._build_weighting(is_money=facts.is_money)
        return _Built(
            alias, POWER_HOURS, weighting, has_time=True, aliases=frozenset({alias, fallback})
        )

    def _build_one_name_quantity(self, node: Quantity) -> _Built:
        """A reference naming one component answers without the component dimension, so
        every component of the answer reads the same value. A name no component holds
        makes every cell a gap."""
        names = tuple(self.facts.list_matches(node))
        owner, targets = self._read_targets(node, names)
        attribute = find_solved_attribute(self.facts, owner, node.attribute)
        facts = self.facts.find_attribute(owner, attribute)
        assert facts is not None, "the check refuses an attribute the type does not declare"
        if not facts.is_over_time:
            return self._build_given_number(self._read_one_name_number(owner, attribute, targets))
        alias = self._add_by_timestep(self._read_one_name_row(owner, attribute, targets))
        weighting = self._build_weighting(is_money=facts.is_money)
        return _Built(alias, POWER_HOURS, weighting, has_time=True, aliases=frozenset({alias}))

    def _read_one_name_number(
        self, owner: str, attribute: str, targets: Sequence[str | None]
    ) -> float | None:
        if len(targets) != 1:
            return None
        values, is_held = self.facts.read_values(owner, attribute, list(targets), False)
        return _build_row(values[0], is_held[0])[0]

    def _read_one_name_row(
        self, owner: str, attribute: str, targets: Sequence[str | None]
    ) -> tuple[float | None, ...]:
        if len(targets) != 1:
            return (None,) * self.facts.timestep_count
        values, is_held = self.facts.read_values(owner, attribute, list(targets), True)
        return _build_row(values[0], is_held[0])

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

    def _build_at_labels(self, leaf: StoredLeaf, names: Sequence[str | None]) -> StoredLeaf:
        """``leaf`` reading the series each of ``names``, the components its rows name,
        holds at the labels of the facts."""
        if not isinstance(self.facts, LabelFacts) or leaf.component_type is None:
            return leaf
        found = self.facts.find_member_read(leaf.component_type, leaf.name, names)
        if found is None or not found[1]:
            return leaf
        member, held = found
        if held >= {name for name in names if name is not None}:
            return replace(leaf, name=member)
        return replace(leaf, members=found)

    def _build_stored_alias(self) -> str:
        return f"stored_{len(self.stored)}"

    def _add_stored(self, leaf: StoredLeaf) -> str:
        return self._record_read(_add_once(self.stored, leaf))

    def _record_read(self, alias: str) -> str:
        self.reads.add(alias)
        return alias

    def _add_given(
        self,
        owner: str,
        attribute: str,
        targets: Sequence[str | None],
        components: tuple[ComponentKey, ...],
    ) -> str:
        numbers = self._read_given_numbers(owner, attribute, targets)
        return self._record_read(
            _add_once(self.given, GivenLeaf(f"given_{len(self.given)}", components, numbers))
        )

    def _add_fallback(
        self,
        owner: str,
        attribute: str,
        targets: Sequence[str | None],
        components: tuple[ComponentKey, ...],
    ) -> str:
        numbers = self._read_given_numbers(owner, attribute, targets)
        leaf = GivenLeaf(f"fallback_{len(self.given)}", components, numbers, is_fallback=True)
        return _add_once(self.given, leaf)

    def _build_weighting(self, *, is_money: bool) -> _Weighting:
        facts = self.facts
        name = facts.framework.money_weighting_name if is_money else facts.energy_weighting_name
        return _Weighting(name, is_money)

    def _read_given_numbers(
        self, owner: str, attribute: str, targets: Sequence[str | None]
    ) -> tuple[float | None, ...]:
        values, is_held = self.facts.read_values(owner, attribute, list(targets), False)
        return tuple(
            float(value) if held else None
            for value, held in zip(values[:, 0], is_held[:, 0], strict=True)
        )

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
        assert leaf.component_type is not None, "only a measure reads several types"
        kind = leaf.component_type.strip().lower()
        names = set(_list_read_names(leaf))
        if leaf.members is not None:
            member, labelled = leaf.members
            held.setdefault((kind, member), set()).update(names & labelled)
            names -= labelled
        held.setdefault((kind, leaf.name), set()).update(names)
    return {pair: frozenset(names) for pair, names in held.items()}


def _list_read_names(leaf: StoredLeaf) -> list[str]:
    """A leaf a step reads holds the target's series, so the names to read are the
    components the step reaches, not the ones it starts from."""
    if leaf.targets is None:
        owner = (leaf.component_type or "").strip().lower()
        return [key.name for key in leaf.components if key.component_type.lower() == owner]
    return [name for name in leaf.targets if name is not None]


def _build_selection(entered: Sequence[_Entered], forces: Sequence[_InForce]) -> DivisorSelection:
    return DivisorSelection(
        _build_joined_conditions(*(force.conditions for force in forces)),
        frozenset().union(*(force.aliases for force in forces)),
        _find_branch_components(forces),
        frozenset().union(*(held.removed for held in entered)),
        entered[0].is_in_reduction,
    )


def _find_branch_components(forces: Sequence[_InForce]) -> tuple[ComponentKey, ...] | None:
    """The innermost condition that keeps a component axis names the cells, and the
    branches around it are read over that same axis."""
    return next(
        (force.components for force in reversed(forces) if force.components is not None), None
    )


def _list_removed_axes(node: Call | None) -> frozenset[str]:
    """A reduction that names no axis removes both."""
    if node is None:
        return frozenset({TIME})
    return frozenset({node.over}) if node.over is not None else frozenset({TIME, COMPONENTS})


def _build_joined_logic(operator: LogicalOperator, left: str, right: str) -> str:
    """A gap on either side is a gap, where SQL answers ``NULL OR true`` as true."""
    joined = f"{left} {_build_logical_joiner(operator)} {right}"
    return f"(CASE WHEN {left} IS NULL OR {right} IS NULL THEN NULL ELSE {joined} END)"


def _build_joined_conditions(*parts: Sequence[str]) -> tuple[str, ...]:
    """Each condition once, in the order it was met: the same ``where`` can reach a cell
    through both sides of an operation."""
    return tuple(dict.fromkeys(held for part in parts for held in part))


def _read_once(built: _Built) -> str:
    """A value with no once-charged part charges nothing once."""
    return "0.0" if built.once is None else built.once


def _build_combined_once(operator: Operator, left: _Built, right: _Built) -> str | None:
    """The once-charged part of an operation that counts the hours once. It follows the
    value, so a sum keeps it and a product or a quotient scales it by the other side."""
    if left.once is None and right.once is None:
        return None
    match operator:
        case Operator.ADD:
            return f"({_read_once(left)} + {_read_once(right)})"
        case Operator.SUBTRACT:
            return f"({_read_once(left)} - {_read_once(right)})"
        case Operator.MULTIPLY if right.once is None:
            return f"({left.once} * {right.sql})"
        case Operator.MULTIPLY if left.once is None:
            return f"({left.sql} * {right.once})"
        case Operator.DIVIDE if right.once is None:
            divisor = right.sql
            return f"(CASE WHEN {divisor} = 0 THEN 0.0 ELSE {left.once} / {divisor} END)"
    return None


def _build_either_once(condition: _Built, chosen: _Built, otherwise: _Built) -> str | None:
    if chosen.once is None and otherwise.once is None:
        return None
    return _build_case(condition.sql, _read_once(chosen), _read_once(otherwise))


def _build_case(condition: str, chosen: str, otherwise: str) -> str:
    """A condition that is a gap answers a gap, where a plain ``ELSE`` would read it as
    false and take the otherwise value."""
    return f"(CASE WHEN {condition} THEN {chosen} WHEN NOT ({condition}) THEN {otherwise} END)"


def _build_combined_weighting(
    left: _Weighting | None, right: _Weighting | None
) -> _Weighting | None:
    """A value that reads a price keeps the price's weighting, as a measure of revenue
    does."""
    if left is None or (right is not None and right.is_money):
        return right
    return left


def _calculate_generic(dividend: float | None, divisor: float | None) -> float | None:
    """None where a generic built-in answers a gap: a value it reads is absent, or the
    divisor is zero."""
    if dividend is None or divisor is None or divisor == 0:
        return None
    return dividend / divisor


def build_reduced_once_column(alias: str) -> str:
    """The column a reduction over the components answers its once-charged part in, which
    the cells around it read beside its value."""
    return f"{alias}_once"


def _find_removed_axis(over: str | None, built: _Built, inner: _Alignment) -> str | None:
    """The axis a reduction removes, as the value it reads holds that axis. A reduction over
    the components of a value with no time axis answers one number for the whole version, so
    it removes both axes however the formula writes it, and so does a reduction over time of
    a value with no component axis. A plan that kept the written axis there would join on a
    column its own cells do not hold."""
    if over == COMPONENTS and not built.has_time:
        return None
    if over == TIME and not inner.has_components:
        return None
    return over


def _holds_a_once_charged_part(reduction: str, over: str | None) -> bool:
    """A reduction over the components keeps the time axis, so the cells around it still
    divide by the weighting and it must answer a once-charged part of its own. A maximum,
    a minimum and a count answer none."""
    return over == COMPONENTS and reduction in {"sum", _MEAN}


def _is_collapsing_mean(reduction: str, over: str | None) -> bool:
    """A mean that removes the time axis, which is the one reduction that reads a
    once-charged part."""
    return reduction == _MEAN and over != COMPONENTS


def _build_measure_call(name: str, selection: Selection | None, node: Call) -> Call:
    """The measure call a generic built-in reads, marked where the built-in's own call
    stands, because the text the user wrote holds no formula."""
    arguments = () if selection is None else (selection,)
    return Call(name, arguments, node.position, end=node.end)


def _build_counting_conditions(node: Call, value: Expression, sql: str) -> tuple[str, ...]:
    """A count of a condition counts only the cells the condition holds for."""
    if node.function != _COUNT or not isinstance(value, Comparison | LogicalOperation | LogicalNot):
        return ()
    return (sql,)


def _build_counted(node: Expression, sql: str) -> str:
    """A condition the reduction reads counts 1 where it holds and 0 where it does not.
    Every other value is already a number."""
    if isinstance(node, Comparison | LogicalOperation | LogicalNot):
        return f"({sql})::DOUBLE"
    return sql


def _build_compared(comparator: Comparator, left: str, right: str) -> str:
    """A comparison that reads a NaN answers false, and `not equal` answers true, as
    ``captured_answers.json`` records. DuckDB orders a NaN above every number, so it
    answers true for `>` and `>=`, and holds two NaNs equal. A gap on either side is a gap,
    which the NaN tests alone would turn into true or false."""
    if comparator is Comparator.NOT_EQUAL:
        compared = f"isnan({left}) OR isnan({right}) OR {left} <> {right}"
    else:
        held = f"NOT isnan({left}) AND NOT isnan({right})"
        compared = f"{held} AND {left} {_COMPARATORS[comparator]} {right}"
    return f"(CASE WHEN {left} IS NULL OR {right} IS NULL THEN NULL ELSE {compared} END)"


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
