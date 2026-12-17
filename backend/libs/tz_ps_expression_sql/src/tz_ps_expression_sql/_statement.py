"""A plan rendered as one statement a warehouse runs over the values it holds. The
statement streams: it builds no grid, and makes one row of numbers whatever the network's
size."""

from __future__ import annotations

import bisect
from collections.abc import Sequence
from dataclasses import dataclass, replace

from tz_ps_expressions import COMPONENTS, TIME
from tz_ps_models import ComponentKey

from tz_ps_expression_sql._plan import (
    MEASURE_TOTAL,
    POWER_HOURS,
    AggregateGrouping,
    AggregatePlan,
    DivisorCheck,
    DivisorSelection,
    GivenLeaf,
    ReducedLeaf,
    StoredLeaf,
    TimestepLeaf,
    build_reduced_once_column,
)

_ComponentLeaf = StoredLeaf | GivenLeaf | ReducedLeaf
"""A leaf the statement reads one value per component from."""

_SharedLeaf = TimestepLeaf | ReducedLeaf
"""A leaf the statement reads one value per timestep from, which every component shares."""

SERIES_TABLE = "expression_series"
"""One row per value of a series the version holds: ``component_type``,
``component_name``, ``attribute``, ``timestep_index`` and ``value``. An implementer must
cover every series the plan names, whether the version keeps it in its document or in
parquet, and must give ``value`` as NULL where the series holds no number there. A row
with no number is what tells a series that holds none from a component that stores no
series, which takes its one number instead."""

MEASURES_TABLE = "expression_measures"
"""One row per component, measure and timestep of the measures the version holds:
``component_type``, ``component_name``, ``name``, ``timestep_index`` and ``value``.
``timestep_index`` is NULL on the row holding the value's total over the horizon.

An implementer must add up the several rows one component can hold of one measure and
timestep: a framework writes a branch's flow once for each bus it connects, and a formula
reads their sum. The adding belongs to the implementer, which knows how many of its rows
carry a port, because a statement that added them itself would hold one group for every
component and timestep of the network.

A row holding no number is a gap, as one of a series is: a total leaves it out, a mean
divides by the cells it counted, and a maximum answers nothing where every cell is a gap.

A component that holds a measure's total over the horizon must hold that measure's rows
over time as well. A formula repeats such a total over every timestep, where one aggregate
reads no cell, so an implementer refuses that read rather than answering a different number.

Two rows of one component, bus and timestep are refused only where the implementer adds no
rows up. A formula adds them, so an implementer that already adds a component's port rows
together adds a repeated row the same way, and nothing is left to refuse.
"""

_COMPONENT = "component_name"

_COMPONENT_TYPE = "component_type"

_TIMESTEP = "timestep_index"

_TARGET = "target_name"

_CELLS = "cells"

_WEIGHTS = "weights"

_BUCKET = "bucket"

_AXIS = "timesteps"

_ONCE = "once_charged"
"""The time axis every leaf and every weighting is indexed by."""

_COMPONENTS = "components"

_VALUE = "cell_value"

_WEIGHT = "weight"

_HELD = "value IS NOT NULL AND NOT isnan(value)"

ANSWER_COLUMN = "answer"

HELD_COLUMN = "is_held"

COUNT_COLUMN = "cell_count"

NEGATIVE_COLUMN = "negative"

GROUP_COLUMN = "group_index"

TIMESTEP_COLUMN = _TIMESTEP

_GROUP = "group_index"

_COUNT = "count"

_FOLDED_REDUCTIONS = frozenset({"sum", "mean", "max", "min"})
"""The reductions of a whole formula that read a folded fallback. ``MEASURE_TOTAL`` reads a
measure, which has no fallback."""

_EXTREMES = frozenset({"max", "min"})

_SUMMED = "summed"

_COUNTED = "counted"

_WEIGHED = "weighed"

_PARTIAL = "partial"
"""What one part of a folded answer makes of its own cells with the answer's aggregate: a
sum for a sum or a mean, and the extreme for a maximum or a minimum."""

_STEPS = "steps"

_TOTALS = "axis_totals"

_STATIC_PART = "static_part"

_PARTS = "parts"

_HAS_ZERO_WEIGHT = "has_zero_weight"

_KEY_GROUPS = "key_groups"

_KEY_GROUP = "key_group"

_NEGATIVE_PARTIAL = "negative_partial"


@dataclass(frozen=True)
class AggregateStatement:
    """``sql`` answers ``group_index``, ``timestep_index``, ``answer`` and ``is_held``,
    then one column per divisor saying whether any cell that division aggregated divided
    by zero.

    A plan that states its own reduction answers exactly one row, whose ``group_index``
    and ``timestep_index`` are null. A grouped plan answers one row for each group that
    holds a cell, and for each timestep where the formula varies over time; ``is_held`` is
    null on the one row such a plan answers when it holds no cell at all, which is what
    tells that apart from a group whose answer is null.

    ``cell_count`` is how many held cells each number combines, which a caller that folds
    several of these numbers into one divides a mean by. On the one row of a plan that
    states its own reduction it counts the cells that reduction read, so a sum of nothing
    tells itself apart from a true zero. Where the plan splits by sign, ``answer`` is the
    part of the number its cells above zero make and ``negative`` the part below zero, each
    summed on its own, so a small part is not lost in a large one of the other sign.
    ``negative`` is null where the plan does not split.
    """

    sql: str
    parameters: tuple[object, ...]
    divisor_columns: tuple[str, ...]


def build_aggregate_statement(plan: AggregatePlan) -> AggregateStatement:
    parameters: list[object] = []
    folded = _find_folded_fallback(plan)
    parts = [
        _build_axis(plan, parameters),
        *(_build_given(leaf, parameters) for leaf in plan.given),
        *(_build_stored(leaf, plan, parameters) for leaf in plan.stored),
        *(
            _build_by_timestep(leaf, parameters, _find_read_window(plan))
            for leaf in plan.by_timestep
        ),
        *(_build_reduced(leaf, plan, parameters) for leaf in plan.reduced),
        _build_components(
            _COMPONENTS,
            plan.components if plan.has_components else None,
            parameters,
            plan.grouping,
            is_typed=_is_read_typed(plan),
        ),
        _build_weights(
            _WEIGHTS, plan.weighting, parameters, _find_window(plan), _find_bucket_starts(plan)
        ),
        _build_cells(_build_cells_plan(plan, folded)),
        *(_build_divisor_cells(plan, divisor, parameters) for divisor in plan.divisors),
    ]
    if plan.grouping is not None and plan.grouping.key_groups:
        parts.append(_build_key_groups(plan.grouping, parameters))
    if folded is not None:
        parts.append(_build_static_cells(plan, folded))
    return AggregateStatement(
        f"WITH {', '.join(parts)} {_build_answer(plan, folded)}",
        tuple(parameters),
        tuple(divisor.alias for divisor in plan.divisors),
    )


def _find_folded_fallback(plan: AggregatePlan) -> StoredLeaf | None:
    """The leaf whose fallback this statement reads once for each component, or None to
    keep the rows. Written out at every timestep, the fallback of a large network takes
    more memory than one query may take."""
    if not _can_fold_answer(plan) or not _can_fold_cells(plan):
        return None
    leaf = plan.stored[0]
    if leaf.fallback is None or not leaf.is_over_time or leaf.targets is not None:
        return None
    if leaf.is_optional or plan.aliases - {leaf.alias, leaf.fallback} - _build_given_aliases(plan):
        return None
    return leaf


def _can_fold_answer(plan: AggregatePlan) -> bool:
    grouping = plan.grouping
    if grouping is None:
        return plan.reduction in _FOLDED_REDUCTIONS
    return not grouping.is_split_by_sign


def _can_fold_cells(plan: AggregatePlan) -> bool:
    """Whether the cells read one stored leaf and nothing else that can change between two
    timesteps. A static cell's sum over time is its value times the weighting, which only a
    power takes; a plan that reads one attribute and no measure is always one today."""
    if not plan.has_components or not plan.has_time or plan.once is not None:
        return False
    if plan.hours != POWER_HOURS or plan.reduced or plan.divisors or plan.by_timestep:
        return False
    return len(plan.stored) == 1 and not _is_read_typed(plan)


def _build_given_aliases(plan: AggregatePlan) -> frozenset[str]:
    """The leaves holding one number for each component, which a folded cell reads beside
    its fallback."""
    return frozenset(leaf.alias for leaf in plan.given if not leaf.is_fallback)


def _build_cells_plan(plan: AggregatePlan, folded: StoredLeaf | None) -> AggregatePlan:
    """The plan the cells are read from. A folded fallback is read beside them, so the leaf
    there holds its stored rows alone."""
    if folded is None:
        return plan
    return replace(plan, stored=(replace(folded, fallback=None),))


def _build_static_cells(plan: AggregatePlan, leaf: StoredLeaf) -> str:
    """The one cell of each component that stores no series, which stands for that
    component's cell at every timestep, under the conditions every cell takes.

    Only a component with no stored row at all reads its one number, gap rows included, as
    the rows this replaces read it. A number that is not held reads no cell, and a NaN reads
    one, because the cells this replaces were not tested for one.
    """
    columns = [f"({plan.sql}) AS {_VALUE}"]
    if plan.grouping is not None:
        columns.insert(0, _GROUP)
    if plan.grouping is not None and plan.grouping.aggregate == _COUNT:
        columns.append(_build_counted_columns(plan))
    given = [found for found in _list_read_leaves(plan, plan.aliases) if found is not leaf]
    sources = [
        f"{_build_fallen_rows(leaf)} AS {leaf.alias}_held",
        f"JOIN {_COMPONENTS} USING ({_COMPONENT})",
        *(_build_leaf_join(found) for found in _list_leaves_widest_first(given)),
    ]
    conditions = _list_held_conditions(plan.sql, plan.conditions)
    return (
        f"{_build_static(leaf)} AS (SELECT {', '.join(columns)} "
        f"FROM {' '.join(sources)}{_build_where(conditions)})"
    )


def _build_fallen_rows(leaf: StoredLeaf) -> str:
    """The one number of each component that stores no series of this leaf, under the
    leaf's own alias, so the formula reads it where it reads a stored value."""
    fallback = leaf.fallback
    assert fallback is not None, "a folded leaf holds a fallback"
    return (
        f"(SELECT {fallback}.{_COMPONENT}, {fallback}.value AS {leaf.alias} FROM {fallback} "
        f"WHERE {fallback}.value IS NOT NULL AND NOT EXISTS "
        f"(SELECT 1 FROM {_build_names(leaf)} AS stored "
        f"WHERE stored.{_COMPONENT} = {fallback}.{_COMPONENT}))"
    )


def _build_static(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_static"


def build_empty_series_select() -> str:
    """An empty stand-in for ``SERIES_TABLE``, for a version holding none of the series the
    plan names."""
    return _build_empty_select((_COMPONENT_TYPE, _COMPONENT, "attribute"))


def build_empty_measures_select() -> str:
    """An empty stand-in for ``MEASURES_TABLE``, for a version that holds no measure, a
    warehouse that keeps none, or a formula that names none."""
    return _build_empty_select((_COMPONENT_TYPE, _COMPONENT, "name"))


def _build_empty_select(names: Sequence[str]) -> str:
    columns = [f"NULL::VARCHAR AS {name}" for name in names]
    columns.extend([f"NULL::INTEGER AS {_TIMESTEP}", "NULL::DOUBLE AS value"])
    return f"SELECT {', '.join(columns)} WHERE false"


def _build_components(
    alias: str,
    components: Sequence[ComponentKey] | None,
    parameters: list[object],
    grouping: AggregateGrouping | None = None,
    *,
    is_typed: bool = False,
) -> str:
    """The components the answer covers, with the group each one belongs to where the
    caller reduces the formula itself. There is one row per component, not one per cell,
    so the whole column is small.

    ``is_typed`` carries the component type beside the name, which a leaf reading several
    types at once joins on: a name is unique inside its type and not across types.

    None is the formula whose every reference names one component: it answers one value
    the components share, so it carries one anonymous row and no leaf joins on it. The
    caller still groups such a formula, into the one group that row belongs to.
    """
    if components is None:
        group = "" if grouping is None else f", 0::INTEGER AS {_GROUP}"
        return f"{alias} AS (SELECT NULL::VARCHAR AS {_COMPONENT}{group})"
    columns = []
    if is_typed:
        columns.append(f"unnest(?::VARCHAR[]) AS {_COMPONENT_TYPE}")
        parameters.append([key.component_type for key in components])
    columns.append(f"unnest(?::VARCHAR[]) AS {_COMPONENT}")
    parameters.append([key.name for key in components])
    if grouping is not None:
        columns.append(f"unnest(?::INTEGER[]) AS {_GROUP}")
        parameters.append(list(grouping.codes))
    return f"{alias} AS (SELECT {', '.join(columns)})"


def _build_given(leaf: GivenLeaf, parameters: list[object]) -> str:
    """A number the component already holds travels with the statement: there is one per
    component, not one per cell, so the whole column is small."""
    columns = []
    if _is_typed(leaf):
        columns.append(f"unnest(?::VARCHAR[]) AS {_COMPONENT_TYPE}")
        parameters.append([key.component_type for key in leaf.components])
    columns.append(f"unnest(?::VARCHAR[]) AS {_COMPONENT}")
    parameters.extend([[key.name for key in leaf.components], list(leaf.numbers)])
    columns.append("unnest(?::DOUBLE[]) AS value")
    return f"{leaf.alias} AS (SELECT {', '.join(columns)})"


def _build_stored(leaf: StoredLeaf, plan: AggregatePlan, parameters: list[object]) -> str:
    """A series' gaps stay in, so a leaf that falls back can tell a series of nothing but
    gaps from a component that stores no series. That leaf takes a second part naming the
    components the version stores it for: reading its own rows again instead would make
    DuckDB hold every one of them.

    A window narrows the rows this leaf reads, and never the rows that name those
    components: a component whose series lies outside the window still stores one, so it
    must not fall back to its one number there."""
    table, column = (MEASURES_TABLE, "name") if leaf.is_measure else (SERIES_TABLE, "attribute")
    step = f"{_TIMESTEP} IS NOT NULL" if leaf.is_over_time else f"{_TIMESTEP} IS NULL"
    columns = f"{_build_component_columns(leaf)}, {_build_moved_timestep(leaf, plan, parameters)}"
    named = list(_list_name_parameters(leaf))
    if leaf.component_type is None:
        held = f"WHERE {column} = ? AND {step}"
        parameters.append(leaf.name)
    else:
        held = (
            f"WHERE lower({_COMPONENT_TYPE}) = lower(?) AND {column} = {_build_name(leaf)} "
            f"AND {step}"
        )
        parameters.extend([leaf.component_type, *named])
    window = _build_stored_window(leaf, plan, parameters)
    parts = [f"{leaf.alias} AS (SELECT {columns}, value FROM {table} {held}{window})"]
    if leaf.targets is not None:
        parameters.extend([[key.name for key in leaf.components], list(leaf.targets)])
        parts.append(
            f"{_build_targets(leaf)} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT}, "
            f"unnest(?::VARCHAR[]) AS {_TARGET})"
        )
    if leaf.fallback is not None:
        assert leaf.component_type is not None, "a measure has no fallback"
        parameters.extend([leaf.component_type, *named])
        parts.append(f"{_build_names(leaf)} AS ({_build_stored_names(leaf, table, held)})")
    return ", ".join(parts)


def _build_name(leaf: StoredLeaf) -> str:
    """The name a row of this leaf is held under, which for a component that holds the
    leaf for one label is the member's name. Such a component reads no row under the plain
    name, so one that holds a series under both reads the label's."""
    if leaf.members is None:
        return "?"
    return f"CASE WHEN list_contains(?::VARCHAR[], {_COMPONENT}) THEN ? ELSE ? END"


def _list_name_parameters(leaf: StoredLeaf) -> list[object]:
    if leaf.members is None:
        return [leaf.name]
    member, labelled = leaf.members
    return [sorted(labelled), member, leaf.name]


def _build_moved_timestep(leaf: StoredLeaf, plan: AggregatePlan, parameters: list[object]) -> str:
    """A row's timestep counted from the plan's first timestep, which the axis and the
    weighting count from."""
    if not leaf.is_over_time or not plan.first_timestep:
        return _TIMESTEP
    parameters.append(plan.first_timestep)
    return f"{_TIMESTEP} - ? AS {_TIMESTEP}"


def _build_stored_window(leaf: StoredLeaf, plan: AggregatePlan, parameters: list[object]) -> str:
    """The rows a leaf over time reads, by their place in the version's own time axis."""
    window = _find_read_window(plan)
    if not leaf.is_over_time or (window is None and not plan.first_timestep):
        return ""
    start, stop = (0, plan.timestep_count) if window is None else window
    return _build_window_filter(
        (plan.first_timestep + start, plan.first_timestep + stop), parameters
    )


def _build_stored_names(leaf: StoredLeaf, table: str, held: str) -> str:
    """The components the version stores this leaf's series for, which a step reads
    through its targets: a component whose target stores one does not fall back."""
    named = _build_component_columns(leaf)
    stored = f"SELECT DISTINCT {named} FROM {table} {held}"
    if leaf.targets is None:
        return stored
    stepped = named.replace(_COMPONENT, f"targets.{_COMPONENT}", 1)
    return (
        f"SELECT DISTINCT {stepped} FROM ({stored}) AS stored "
        f"JOIN {_build_targets(leaf)} AS targets ON targets.{_TARGET} = stored.{_COMPONENT}"
    )


def _build_targets(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_targets"


def _build_names(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_names"


def _build_by_timestep(
    leaf: TimestepLeaf, parameters: list[object], window: tuple[int, int] | None = None
) -> str:
    """One value per timestep that every component shares. The list arrives whole and is
    indexed from one, as the weighting is."""
    parameters.append(list(leaf.numbers))
    return (
        f"{leaf.alias} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS value "
        f"FROM (SELECT ?::DOUBLE[] AS held), {_build_axis_rows(window, parameters)})"
    )


def _find_window(plan: AggregatePlan) -> tuple[int, int] | None:
    """The timesteps the answer keeps, where the caller asked for fewer than the horizon."""
    return None if plan.grouping is None else plan.grouping.window


def _find_read_window(plan: AggregatePlan) -> tuple[int, int] | None:
    """The window a leaf may read alone. A reduction written inside the formula reads the
    whole horizon, and its cells read the same leaves, so a plan that holds one reads every
    timestep and lets the weighting narrow the answer."""
    return None if plan.reduced else _find_window(plan)


def _build_axis(plan: AggregatePlan, parameters: list[object]) -> str:
    """The time axis, declared before every leaf: a value a component falls back to is read
    at each of these timesteps, and a leaf can be read before any weighting is.

    A read window narrows it, which is what keeps a fallback from crossing every component
    with every timestep of the horizon. That is safe because a plan holding a reduction
    written inside the formula takes no read window, and such a reduction is the one reader
    of this axis that needs the whole horizon."""
    window = _find_read_window(plan)
    if window is not None:
        parameters.extend(window)
        return f"{_AXIS} AS (SELECT * FROM range(?, ?) AS axis({_TIMESTEP}))"
    parameters.append(plan.timestep_count)
    return f"{_AXIS} AS (SELECT * FROM range(?) AS axis({_TIMESTEP}))"


def _build_weights(
    alias: str,
    weighting: Sequence[float],
    parameters: list[object],
    window: tuple[int, int] | None = None,
    bucket_starts: tuple[int, ...] | None = None,
) -> str:
    """The weighting as one row per timestep. The list arrives whole and is indexed from
    one, so a window takes its own rows from the list by the same index. With buckets, each
    row also names the first timestep of its bucket.

    Every cell of the answer joins these rows, so a window here is what narrows the answer
    to the timesteps the caller asked for."""
    parameters.append(list(weighting))
    if bucket_starts is None:
        return (
            f"{alias} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS {_WEIGHT} "
            f"FROM (SELECT ?::DOUBLE[] AS held), {_build_axis_rows(window, parameters)})"
        )
    parameters.append(_build_bucket_of_each_timestep(bucket_starts, len(weighting)))
    return (
        f"{alias} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS {_WEIGHT}, "
        f"buckets[{_TIMESTEP} + 1] AS {_BUCKET} "
        f"FROM (SELECT ?::DOUBLE[] AS held, ?::INTEGER[] AS buckets), "
        f"{_build_axis_rows(window, parameters)})"
    )


def _find_bucket_starts(plan: AggregatePlan) -> tuple[int, ...] | None:
    return None if plan.grouping is None else plan.grouping.bucket_starts


def _build_bucket_of_each_timestep(
    bucket_starts: tuple[int, ...], timestep_count: int
) -> list[int]:
    """The first timestep of the bucket each timestep falls in. A timestep before the first
    bucket lies outside the window, which no answered row reads."""
    return [
        bucket_starts[max(bisect.bisect_right(bucket_starts, timestep) - 1, 0)]
        for timestep in range(timestep_count)
    ]


def _build_window_filter(window: tuple[int, int] | None, parameters: list[object]) -> str:
    """What narrows a stored read to the window, so the scan reads the window's rows alone
    rather than every row of the horizon."""
    if window is None:
        return ""
    parameters.extend(window)
    return f" AND {_TIMESTEP} >= ? AND {_TIMESTEP} < ?"


def _build_axis_rows(window: tuple[int, int] | None, parameters: list[object]) -> str:
    """The whole time axis, or a window's own rows of it, named by their place in the
    whole."""
    if window is None:
        return _AXIS
    parameters.extend(window)
    return f"(SELECT * FROM range(?, ?) AS axis({_TIMESTEP}))"


def _build_reduced(leaf: ReducedLeaf, plan: AggregatePlan, parameters: list[object]) -> str:
    """A reduction written inside the formula, as cells of its own and the one row per
    component, per timestep or per version that it reduces them to.

    The axis the reduction keeps leads the join, so a component or a timestep that holds no
    cell still answers: a sum of nothing is 0 and holds it, where a maximum of nothing
    holds nothing and ``HAVING`` drops it.
    """
    components = f"{leaf.alias}_components"
    weights = f"{leaf.alias}_weights"
    parts = [
        _build_components(
            components,
            leaf.components if leaf.has_components else None,
            parameters,
            is_typed=_has_typed_leaf(_list_read_leaves(plan, leaf.aliases)),
        ),
        _build_weights(weights, leaf.weighting, parameters),
        _build_reduced_cells(leaf, plan, components, weights),
        f"{leaf.alias} AS ({_build_reduced_rows(leaf, components)})",
    ]
    return ", ".join(parts)


def _build_reduced_cells(
    leaf: ReducedLeaf, plan: AggregatePlan, components: str, weights: str
) -> str:
    """One row per held cell of the reduction, with the axis it keeps and what each cell
    weighs. A reduction over the components counts each cell once, whatever its timestep
    stands for."""
    weight = _WEIGHT if leaf.has_time and not leaf.is_by_timestep else "1.0"
    columns = [f"({leaf.sql}) AS {_VALUE}", f"{weight} AS {_WEIGHT}"]
    if leaf.once is not None:
        columns.append(f"({leaf.once}) AS {_ONCE}")
    if leaf.is_by_component:
        columns.insert(0, _build_component_columns(leaf))
    elif leaf.is_by_timestep:
        columns.insert(0, _TIMESTEP)
    sources = _build_sources(
        _list_read_leaves(plan, leaf.aliases),
        components,
        leaf.has_time,
        _list_read_shared(plan, leaf.aliases),
        weights,
        _list_read_scalars(plan, leaf.aliases),
    )
    conditions = _list_held_conditions(leaf.sql, leaf.conditions)
    return (
        f"{leaf.alias}_cells AS (SELECT {', '.join(columns)} "
        f"FROM {sources}{_build_where(conditions)})"
    )


def _build_reduced_rows(leaf: ReducedLeaf, components: str) -> str:
    """The time axis leads a reduction over the components, rather than the weighting,
    because both the weighting and the cells carry a ``weight`` column."""
    hours = None if leaf.is_by_timestep else leaf.hours
    value = f"{_build_reduction(leaf.reduction, hours, leaf.once)} AS value"
    held = f"HAVING {_build_held(leaf.reduction)}"
    if leaf.is_by_component:
        named = _build_component_columns(leaf)
        source = f"{components} LEFT JOIN {leaf.alias}_cells USING ({named})"
        return f"SELECT {named}, {value} FROM {source} GROUP BY {named} {held}"
    if leaf.is_by_timestep:
        source = f"{_AXIS} LEFT JOIN {leaf.alias}_cells USING ({_TIMESTEP})"
        columns = f"{_TIMESTEP}, {value}{_build_answered_once(leaf)}"
        return f"SELECT {columns} FROM {source} GROUP BY {_TIMESTEP} {held}"
    return f"SELECT {value} FROM {leaf.alias}_cells {held}"


def _build_answered_once(leaf: ReducedLeaf) -> str:
    """What a reduction over the components answers as its own once-charged part: the part
    its cells charge, added up, and divided by what a mean counted."""
    if leaf.once is None:
        return ""
    summed = f"coalesce(sum({_ONCE}), 0.0)"
    divided = f"{summed} / nullif(sum({_WEIGHT}), 0)" if leaf.reduction == "mean" else summed
    return f", {divided} AS {_ONCE}"


def _build_cells(plan: AggregatePlan) -> str:
    """One row per held cell. A cell survives only where every value it reads is held: an
    inner join takes it away where a required leaf holds no row, and the value test below
    takes it away where an optional one holds none."""
    columns = [f"({plan.sql}) AS {_VALUE}", f"{_WEIGHT if plan.has_time else '1.0'} AS {_WEIGHT}"]
    if plan.once is not None:
        columns.append(f"({plan.once}) AS {_ONCE}")
    if plan.grouping is not None:
        columns.insert(0, _GROUP)
        if plan.has_time:
            columns.insert(1, _TIMESTEP)
        if plan.grouping.aggregate == _COUNT:
            # A count answers how many components a group holds, so the cell names its own.
            columns.append(_build_counted_columns(plan))
    sources = _build_sources(
        _list_read_leaves(plan, plan.aliases),
        _COMPONENTS,
        plan.has_time,
        _list_read_shared(plan, plan.aliases),
        _WEIGHTS,
        _list_read_scalars(plan, plan.aliases),
    )
    conditions = _list_held_conditions(plan.sql, plan.conditions)
    return f"{_CELLS} AS (SELECT {', '.join(columns)} FROM {sources}{_build_where(conditions)})"


def _build_divisor_cells(
    plan: AggregatePlan, divisor: DivisorCheck, parameters: list[object]
) -> str:
    """The cells this one division reads, which are not the whole formula's: a division
    lines its two sides up with each other alone, and refuses from those cells and the
    conditions that leave one out."""
    reads = _Reads.build(plan, divisor.aliases)
    if reads.is_empty:
        return _build_scalar_divisor_cells(plan, divisor, parameters)
    selections = [
        _Selection.build(plan, divisor, index, reads) for index in range(len(divisor.selections))
    ]
    components = f"{divisor.alias}_components"
    is_typed = _has_typed_leaf(reads.leaves) or any(selection.is_typed for selection in selections)
    held = _build_components(components, divisor.components, parameters, is_typed=is_typed)
    weights = _build_reduction_weights(plan, is_in_reduction=divisor.is_in_reduction)
    sources = _build_sources(
        reads.leaves, components, reads.has_time, reads.shared, weights, reads.scalars
    )
    if not selections:
        return (
            f"{held}, {divisor.alias}_cells AS (SELECT ({divisor.sql}) AS {_VALUE} "
            f"FROM {sources}{_build_where(_list_divided_conditions(divisor))})"
        )
    parts = [held, *(selection.build_cte(parameters) for selection in selections)]
    return ", ".join([*parts, _build_selected_divisor_cells(divisor, sources, selections)])


@dataclass(frozen=True)
class _Reads:
    """What a set of aliases reads: one value per component, one per timestep, or one."""

    leaves: list[_ComponentLeaf]
    shared: list[_SharedLeaf]
    scalars: list[ReducedLeaf]

    @classmethod
    def build(cls, plan: AggregatePlan, aliases: frozenset[str]) -> _Reads:
        return cls(
            _list_read_leaves(plan, aliases),
            _list_read_shared(plan, aliases),
            _list_read_scalars(plan, aliases),
        )

    @property
    def is_empty(self) -> bool:
        return not self.leaves and not self.shared and not self.scalars

    @property
    def has_time(self) -> bool:
        return _has_time(self.leaves) or bool(self.shared)


@dataclass(frozen=True)
class _Selection:
    """The cells of the branches that select a reduction holding a division, one row for
    each value of the axes that reduction keeps, which the division's cells join on."""

    plan: AggregatePlan
    alias: str
    selection: DivisorSelection
    reads: _Reads
    is_by_component: bool
    is_by_timestep: bool
    is_typed: bool
    """Whether the join names the component type: only a leaf of several types does, as
    the formula pairs two single-type selections of different types by name alone."""

    @classmethod
    def build(
        cls, plan: AggregatePlan, divisor: DivisorCheck, index: int, divided: _Reads
    ) -> _Selection:
        selection = divisor.selections[index]
        reads = _Reads.build(plan, selection.aliases)
        is_by_component = (
            COMPONENTS not in selection.removed
            and selection.components is not None
            and bool(reads.leaves)
            and bool(divided.leaves)
        )
        return cls(
            plan,
            f"{divisor.alias}_selection_{index}",
            selection,
            reads,
            is_by_component=is_by_component,
            is_by_timestep=TIME not in selection.removed and reads.has_time and divided.has_time,
            is_typed=is_by_component
            and (_has_typed_leaf(reads.leaves) or _has_typed_leaf(divided.leaves)),
        )

    @property
    def kept_columns(self) -> list[str]:
        columns = _list_kept_component_columns(
            is_by_component=self.is_by_component, is_typed=self.is_typed
        )
        return [*columns, _TIMESTEP] if self.is_by_timestep else columns

    def build_cte(self, parameters: list[object]) -> str:
        components = f"{self.alias}_components"
        is_typed = self.is_typed or _has_typed_leaf(self.reads.leaves)
        held = _build_components(
            components, self.selection.components, parameters, is_typed=is_typed
        )
        weights = _build_reduction_weights(
            self.plan, is_in_reduction=self.selection.is_in_reduction
        )
        sources = _build_sources(
            self.reads.leaves,
            components,
            self.reads.has_time,
            self.reads.shared,
            weights,
            self.reads.scalars,
        )
        selected = " AND ".join(f"({condition})" for condition in self.selection.conditions)
        kept = ", ".join(self.kept_columns)
        columns = f"{kept}, " if kept else ""
        grouped = f" GROUP BY {kept}" if kept else ""
        return (
            f"{held}, {self.alias} AS (SELECT {columns}bool_or({selected}) AS is_selected "
            f"FROM {sources}{grouped})"
        )

    def build_join(self) -> str:
        kept = ", ".join(self.kept_columns)
        return f"JOIN {self.alias} USING ({kept})" if kept else f"CROSS JOIN {self.alias}"


def _list_kept_component_columns(*, is_by_component: bool, is_typed: bool) -> list[str]:
    if not is_by_component:
        return []
    return [_COMPONENT_TYPE, _COMPONENT] if is_typed else [_COMPONENT]


def _build_selected_divisor_cells(
    divisor: DivisorCheck, sources: str, selections: Sequence[_Selection]
) -> str:
    """A division inside a reduction that a branch takes whole: each value the reduction
    keeps is selected where any cell of the branch is, before the division's own
    conditions narrow the cells."""
    kept = " AND ".join(f"({condition})" for condition in _list_divided_conditions(divisor))
    named = sorted({column for selection in selections for column in selection.kept_columns})
    columns = "".join(f", {column}" for column in named)
    joins = " ".join(selection.build_join() for selection in selections)
    selected = " AND ".join(f"{selection.alias}.is_selected" for selection in selections)
    return (
        f"{divisor.alias}_cells AS (SELECT {_VALUE} FROM (SELECT ({divisor.sql}) AS {_VALUE}, "
        f"({kept}) AS is_kept{columns} FROM {sources}) AS divided {joins} "
        f"WHERE is_kept AND {selected})"
    )


def _build_reduction_weights(plan: AggregatePlan, *, is_in_reduction: bool) -> str:
    """Every reduction's own weights hold the whole horizon, where the answer's own
    weighting holds the window alone."""
    if is_in_reduction:
        return f"{plan.reduced[0].alias}_weights"
    return _WEIGHTS


def _list_divided_conditions(divisor: DivisorCheck) -> list[str]:
    return [*divisor.conditions, f"({divisor.dividend}) IS NOT NULL"]


def _build_scalar_divisor_cells(
    plan: AggregatePlan, divisor: DivisorCheck, parameters: list[object]
) -> str:
    """A division between two numbers reads no component, so it is one cell of its own
    whatever the formula's own components are. Its conditions read no component either,
    because one that read a leaf would put the division on the joined path above, so they
    go in a WHERE with no table under it, or over the cells of the branches that select
    it."""
    reads = _Reads.build(plan, divisor.aliases)
    selections = [
        _Selection.build(plan, divisor, index, reads) for index in range(len(divisor.selections))
    ]
    conditions = [
        *(f"{selection.alias}.is_selected" for selection in selections),
        *_list_divided_conditions(divisor),
    ]
    parts = [selection.build_cte(parameters) for selection in selections]
    tables = ", ".join(selection.alias for selection in selections)
    source = f" FROM {tables}" if tables else ""
    cells = (
        f"{divisor.alias}_cells AS (SELECT ({divisor.sql}) AS {_VALUE}"
        f"{source}{_build_where(conditions)})"
    )
    return ", ".join([*parts, cells])


def _list_held_conditions(value: str, conditions: Sequence[str]) -> list[str]:
    """A cell whose value is absent is a gap, so no reduction may count it or weigh it.
    Only an optional leaf lets such a cell through the joins."""
    return [*conditions, f"({value}) IS NOT NULL"]


def _build_where(conditions: Sequence[str]) -> str:
    if not conditions:
        return ""
    return f" WHERE {' AND '.join(f'({condition})' for condition in conditions)}"


def _list_read_leaves(plan: AggregatePlan, aliases: frozenset[str]) -> list[_ComponentLeaf]:
    """The leaves ``aliases`` names that the statement reads one value per component from.
    A given leaf that stands in for a stored one is read inside it, not beside it."""
    held: list[_ComponentLeaf] = [
        *plan.stored,
        *(leaf for leaf in plan.given if not leaf.is_fallback),
        *(leaf for leaf in plan.reduced if leaf.is_by_component),
    ]
    return [leaf for leaf in held if leaf.alias in aliases]


def _list_read_shared(plan: AggregatePlan, aliases: frozenset[str]) -> list[_SharedLeaf]:
    held: list[_SharedLeaf] = [
        *plan.by_timestep,
        *(leaf for leaf in plan.reduced if leaf.is_by_timestep),
    ]
    return [leaf for leaf in held if leaf.alias in aliases]


def _list_read_scalars(plan: AggregatePlan, aliases: frozenset[str]) -> list[ReducedLeaf]:
    """A reduction over both axes answers one number the whole version shares, which every
    cell reads."""
    return [
        leaf
        for leaf in plan.reduced
        if leaf.alias in aliases and not leaf.is_by_component and not leaf.is_by_timestep
    ]


def _build_sources(
    leaves: Sequence[_ComponentLeaf],
    components: str,
    has_time: bool,
    by_timestep: Sequence[_SharedLeaf] = (),
    weights: str = _WEIGHTS,
    scalars: Sequence[ReducedLeaf] = (),
) -> str:
    """The widest leaf leads, so the statement never crosses every component with every
    timestep: an inner join to the rows that exist does that work instead. A value every
    component shares leads only where no other leaf can, because it holds one row per
    timestep and crossing it with the components is the widest join there is. No optional
    leaf of either kind leads: it holds no row of its own, so leading with it would drop
    every timestep it has a gap at from the rest of the formula as well."""
    ordered = _list_leaves_widest_first(leaves)
    shared = _list_shared_required_first(by_timestep)
    if ordered and not _is_optional(ordered[0]):
        sources = _build_led_sources(ordered, components, weights, has_time=has_time)
    elif ordered:
        sources = _build_crossed_sources(ordered, components, weights, has_time=has_time)
    elif shared and not _is_shared_optional(shared[0]):
        sources = [f"{_build_shared_subquery(shared[0])} AS {shared[0].alias}_held"]
        shared = shared[1:]
        sources.append(f"CROSS JOIN {components}")
        if has_time:
            sources.append(_build_weights_join(weights, leading=True))
    else:
        sources = [components]
        if has_time:
            sources.append(_build_weights_join(weights, leading=False))
    sources.extend(
        f"{_build_shared_join(leaf)} {_build_shared_subquery(leaf)} AS {leaf.alias}_held "
        f"USING ({_TIMESTEP})"
        for leaf in shared
    )
    sources.extend(_build_scalar_join(leaf) for leaf in scalars)
    return " ".join(sources)


def _build_led_sources(
    ordered: Sequence[_ComponentLeaf], components: str, weights: str, *, has_time: bool
) -> list[str]:
    """The rows the leading leaf holds, which every other leaf narrows or widens. The
    weighting comes first where the leading leaf carries no timestep axis, because a leaf
    after it may still need one."""
    lead = ordered[0]
    sources = [f"{_build_leaf_subquery(lead)} AS {lead.alias}_held"]
    if has_time and not _is_over_time(lead):
        sources.append(_build_weights_join(weights, leading=False))
    sources.append(f"JOIN {components} USING ({_build_component_columns(lead)})")
    if has_time and _is_over_time(lead):
        sources.append(_build_weights_join(weights, leading=True))
    sources.extend(_build_leaf_join(leaf) for leaf in ordered[1:])
    return sources


def _build_crossed_sources(
    ordered: Sequence[_ComponentLeaf], components: str, weights: str, *, has_time: bool
) -> list[str]:
    """Every leaf is optional, so none of them holds a row of its own: the components and
    the weighting make the rows and each leaf joins onto them on the left."""
    sources = [components]
    if has_time:
        sources.append(_build_weights_join(weights, leading=False))
    sources.extend(_build_leaf_join(leaf) for leaf in ordered)
    return sources


def _build_weights_join(weights: str, *, leading: bool) -> str:
    """The timestep axis comes from the leading leaf where it has one, and from the
    weighting itself where no leaf carries it."""
    if leading:
        return f"JOIN {weights} USING ({_TIMESTEP})"
    return f"CROSS JOIN {weights}"


def _build_shared_subquery(leaf: _SharedLeaf) -> str:
    columns = f"{_TIMESTEP}, value AS {leaf.alias}"
    if isinstance(leaf, ReducedLeaf) and leaf.is_by_timestep and leaf.once is not None:
        columns = f"{columns}, {_ONCE} AS {build_reduced_once_column(leaf.alias)}"
    return f"(SELECT {columns} FROM {leaf.alias} WHERE value IS NOT NULL)"


def _build_scalar_join(leaf: ReducedLeaf) -> str:
    """One number the whole formula reads. An optional one joins on the left and keeps no
    row of its own, so the cell stands and the branch that reads it holds no value."""
    if leaf.is_optional:
        return (
            f"LEFT JOIN (SELECT value AS {leaf.alias} FROM {leaf.alias}) "
            f"AS {leaf.alias}_held ON TRUE"
        )
    return (
        f"CROSS JOIN (SELECT value AS {leaf.alias} FROM {leaf.alias} WHERE value IS NOT NULL) "
        f"AS {leaf.alias}_held"
    )


def _build_shared_join(leaf: _SharedLeaf) -> str:
    return "LEFT JOIN" if _is_shared_optional(leaf) else "JOIN"


def _is_shared_optional(leaf: _SharedLeaf) -> bool:
    return leaf.is_optional


def _list_shared_required_first(leaves: Sequence[_SharedLeaf]) -> list[_SharedLeaf]:
    """An optional shared leaf never leads, because it adds no timestep of its own: the
    timesteps it keeps are the ones the leaves before it hold."""
    return [leaf for leaf in leaves if not _is_shared_optional(leaf)] + [
        leaf for leaf in leaves if _is_shared_optional(leaf)
    ]


def _list_leaves_widest_first(leaves: Sequence[_ComponentLeaf]) -> list[_ComponentLeaf]:
    """An optional leaf never leads, because it adds no row of its own: the rows it keeps
    are the rows the leaves before it hold."""
    required = [leaf for leaf in leaves if not _is_optional(leaf)]
    optional = [leaf for leaf in leaves if _is_optional(leaf)]
    return (
        [leaf for leaf in required if _is_typed(leaf)]
        + [leaf for leaf in required if not _is_typed(leaf) and _is_over_time(leaf)]
        + [leaf for leaf in required if not _is_typed(leaf) and not _is_over_time(leaf)]
        + optional
    )


def _is_over_time(leaf: _ComponentLeaf) -> bool:
    return isinstance(leaf, StoredLeaf) and leaf.is_over_time


def _has_time(leaves: Sequence[_ComponentLeaf]) -> bool:
    return any(_is_over_time(leaf) for leaf in leaves)


def _build_leaf_join(leaf: _ComponentLeaf) -> str:
    """An optional leaf joins on the left, so a component the version holds no value for
    keeps its cell and reads 0 there."""
    joiner = "LEFT JOIN" if _is_optional(leaf) else "JOIN"
    return (
        f"{joiner} {_build_leaf_subquery(leaf)} AS {leaf.alias}_held "
        f"USING ({_build_leaf_columns(leaf)})"
    )


def _is_optional(leaf: _ComponentLeaf) -> bool:
    return leaf.is_optional


def _build_leaf_subquery(leaf: _ComponentLeaf) -> str:
    if isinstance(leaf, StoredLeaf) and leaf.fallback is not None:
        return f"({_build_stored_rows(leaf)} {_build_fallback_rows(leaf, leaf.fallback)})"
    if isinstance(leaf, StoredLeaf):
        return f"({_build_stored_rows(leaf)})"
    return (
        f"(SELECT {_build_leaf_columns(leaf)}, value AS {leaf.alias} "
        f"FROM {leaf.alias} WHERE value IS NOT NULL)"
    )


def _build_stored_rows(leaf: StoredLeaf) -> str:
    """The rows the version stores for this leaf, under the components that read them. A
    step reads the target's rows, so it joins the one mapping of component to target, and
    never a row for every pair of components."""
    columns = _build_leaf_columns(leaf)
    if leaf.targets is None:
        return f"SELECT {columns}, value AS {leaf.alias} FROM {leaf.alias} WHERE {_HELD}"
    stepped = columns.replace(_COMPONENT, f"targets.{_COMPONENT}", 1)
    return (
        f"SELECT {stepped}, value AS {leaf.alias} FROM {leaf.alias} "
        f"JOIN {_build_targets(leaf)} AS targets ON targets.{_TARGET} = {leaf.alias}.{_COMPONENT} "
        f"WHERE {_HELD}"
    )


def _build_fallback_rows(leaf: StoredLeaf, fallback: str) -> str:
    """A component that stores no series takes its one number at every timestep. Only a
    component with no row at all takes it, gap rows included, so a stored series of
    nothing but gaps holds nothing. The stored rows stream as they are, and the count of
    components bounds what the fallback adds."""
    columns = _list_component_columns(leaf)
    named = ", ".join(f"{fallback}.{column}" for column in columns)
    matched = " AND ".join(f"stored.{column} = {fallback}.{column}" for column in columns)
    return (
        f"UNION ALL SELECT {named}, axis.{_TIMESTEP}, {fallback}.value "
        f"FROM {fallback} CROSS JOIN {_AXIS} AS axis "
        f"WHERE {fallback}.value IS NOT NULL AND NOT EXISTS "
        f"(SELECT 1 FROM {_build_names(leaf)} AS stored WHERE {matched})"
    )


def _build_leaf_columns(leaf: _ComponentLeaf) -> str:
    """The columns that name one row of ``leaf``, which every join of it uses."""
    named = _build_component_columns(leaf)
    return f"{named}, {_TIMESTEP}" if _is_over_time(leaf) else named


def _build_component_columns(leaf: _ComponentLeaf) -> str:
    return ", ".join(_list_component_columns(leaf))


def _list_component_columns(leaf: _ComponentLeaf) -> list[str]:
    """The columns that name one component of ``leaf``. A leaf holding components of
    several types names each by its type and its name together, because a name is unique
    inside its type and not across types."""
    return [_COMPONENT_TYPE, _COMPONENT] if _is_typed(leaf) else [_COMPONENT]


def _is_typed(leaf: _ComponentLeaf) -> bool:
    return len({key.component_type for key in leaf.components}) > 1


def _has_typed_leaf(leaves: Sequence[_ComponentLeaf]) -> bool:
    return any(_is_typed(leaf) for leaf in leaves)


def _build_answer(plan: AggregatePlan, folded: StoredLeaf | None = None) -> str:
    """Each division reads its own cells, so each one aggregates separately, and its flag
    leads the statement: a grouped plan can answer no row at all while a division of it
    still divided by zero, so the flags must not hang off a row the answer may not hold."""
    columns = [
        f"answered.{GROUP_COLUMN}",
        f"answered.{_TIMESTEP}",
        f"answered.{ANSWER_COLUMN}",
        f"answered.{HELD_COLUMN}",
        f"answered.{COUNT_COLUMN}",
        f"answered.{NEGATIVE_COLUMN}",
        *(f"flags.{divisor.alias}" for divisor in plan.divisors),
    ]
    return (
        f"SELECT {', '.join(columns)} FROM {_build_flags(plan)} AS flags "
        f"LEFT JOIN ({_build_answered(plan, folded)}) AS answered ON true"
    )


def _build_flags(plan: AggregatePlan) -> str:
    if not plan.divisors:
        return "(SELECT 1 AS present)"
    found = ", ".join(
        f"(SELECT coalesce(bool_or({_VALUE} = 0), false) FROM {divisor.alias}_cells) "
        f"AS {divisor.alias}"
        for divisor in plan.divisors
    )
    return f"(SELECT {found})"


def _build_answered(plan: AggregatePlan, folded: StoredLeaf | None = None) -> str:
    grouping = plan.grouping
    if grouping is None and folded is not None:
        return _build_folded_whole(plan, folded)
    if grouping is None:
        return (
            f"SELECT NULL::INTEGER AS {GROUP_COLUMN}, NULL::INTEGER AS {_TIMESTEP}, "
            f"{_build_reduction(plan.reduction, plan.hours, plan.once)} AS {ANSWER_COLUMN}, "
            f"{_build_held(plan.reduction)} AS {HELD_COLUMN}, "
            f"count({_VALUE}) AS {COUNT_COLUMN}, NULL::DOUBLE AS {NEGATIVE_COLUMN} FROM {_CELLS}"
        )
    if grouping.over_time is not None:
        return _build_answered_over_time(plan, grouping, folded)
    if folded is not None and grouping.aggregate == _COUNT:
        return _build_folded_count(plan, folded)
    if folded is not None:
        return _build_folded_answer(grouping, folded)
    is_by_step = plan.has_time and grouping.aggregate != _COUNT
    step = _TIMESTEP if is_by_step else f"NULL::INTEGER AS {_TIMESTEP}"
    grouped = f"{_GROUP}, {_TIMESTEP}" if is_by_step else _GROUP
    return (
        f"SELECT {_GROUP} AS {GROUP_COLUMN}, {step}, "
        f"{_build_grouped_figure(plan, grouping)} AS {ANSWER_COLUMN}, "
        f"true AS {HELD_COLUMN}, count(*) AS {COUNT_COLUMN}, "
        f"{_build_negative(grouping)} AS {NEGATIVE_COLUMN} "
        f"FROM {_CELLS} GROUP BY {grouped}"
    )


def _build_answered_over_time(
    plan: AggregatePlan, grouping: AggregateGrouping, folded: StoredLeaf | None
) -> str:
    answered = _build_groups_over_time(plan, grouping, folded)
    if not grouping.key_groups:
        return answered
    return f"{answered} UNION ALL {_build_key_groups_over_time(plan, grouping, folded)}"


def _build_groups_over_time(
    plan: AggregatePlan, grouping: AggregateGrouping, folded: StoredLeaf | None
) -> str:
    if folded is None:
        return _build_reduced_over_time(plan, grouping, _build_stepped(plan, grouping))
    if grouping.bucket_starts is not None:
        return _build_reduced_over_time(plan, grouping, _build_folded_stepped(grouping, folded))
    return _build_folded_reduced_over_time(plan, grouping, folded)


def _build_key_groups(grouping: AggregateGrouping, parameters: list[object]) -> str:
    """Each group beside every key group it belongs to, one row for each key."""
    groups = [group for _ in grouping.key_groups for group in range(grouping.count)]
    parameters.extend([groups, [group for held in grouping.key_groups for group in held]])
    return (
        f"{_KEY_GROUPS} AS (SELECT unnest(?::INTEGER[]) AS {_GROUP}, "
        f"unnest(?::INTEGER[]) AS {_KEY_GROUP})"
    )


def _build_key_groups_over_time(
    plan: AggregatePlan, grouping: AggregateGrouping, folded: StoredLeaf | None
) -> str:
    """Each key group's figure at each timestep, combined from the parts of the groups it
    holds as one group combines its cells, then reduced over time as a group is."""
    columns = [
        f"{_KEY_GROUP} AS {_GROUP}",
        _TIMESTEP,
        f"{_build_recombined(grouping.aggregate)} AS {_FIGURE}",
    ]
    if grouping.is_split_by_sign:
        columns.append(f"sum({_NEGATIVE_PARTIAL}) AS {_NEGATIVE_FIGURE}")
    stepped = (
        f"SELECT {', '.join(columns)} FROM ({_build_key_parts(grouping, folded)}) AS {_PARTS} "
        f"GROUP BY {_KEY_GROUP}, {_TIMESTEP}"
    )
    return _build_reduced_over_time(plan, grouping, stepped)


def _build_key_parts(grouping: AggregateGrouping, folded: StoredLeaf | None) -> str:
    """The parts of each key group at each timestep. The static cells of a folded answer
    make one figure for each key group before it is repeated over the timesteps, so the rows
    grow with the key groups and not with the groups."""
    stored = (
        f"SELECT {_KEY_GROUP}, {_TIMESTEP}, {_PARTIAL}, {_COUNTED}, {_NEGATIVE_PARTIAL} "
        f"FROM ({_build_group_parts(grouping)}) AS {_STEPPED} JOIN {_KEY_GROUPS} USING ({_GROUP})"
    )
    if folded is None:
        return stored
    static = (
        f"SELECT {_KEY_GROUP}, {_build_partial(grouping.aggregate)} AS {_PARTIAL}, "
        f"count(*) AS {_COUNTED} FROM {_build_static(folded)} "
        f"JOIN {_KEY_GROUPS} USING ({_GROUP}) GROUP BY {_KEY_GROUP}"
    )
    return (
        f"{stored} UNION ALL SELECT {_PARTS}.{_KEY_GROUP}, {_WEIGHTS}.{_TIMESTEP}, "
        f"{_PARTS}.{_PARTIAL}, {_PARTS}.{_COUNTED}, NULL::DOUBLE AS {_NEGATIVE_PARTIAL} "
        f"FROM ({static}) AS {_PARTS} CROSS JOIN {_WEIGHTS}"
    )


def _build_group_parts(grouping: AggregateGrouping) -> str:
    """Each group's part at each timestep, which a key group combines with the parts of its
    other groups. Where the answer splits by sign, the part is the sum above zero."""
    partial = _build_signed_part(">") if grouping.is_split_by_sign else None
    return (
        f"SELECT {_GROUP}, {_TIMESTEP}, {partial or _build_partial(grouping.aggregate)} "
        f"AS {_PARTIAL}, count(*) AS {_COUNTED}, {_build_negative(grouping)} "
        f"AS {_NEGATIVE_PARTIAL} FROM {_CELLS} GROUP BY {_GROUP}, {_TIMESTEP}"
    )


def _build_folded_answer(grouping: AggregateGrouping, leaf: StoredLeaf) -> str:
    """One row for each group and timestep, from two parts: the cells of the series the
    version stores, and the static cells of each group at every timestep.

    Each part carries its own figure and its own count, so this combines the parts rather
    than counting the rows under them. A group and timestep that holds one part alone
    answers from that part, as it answers from the cells of it alone.
    """
    return (
        f"SELECT {_GROUP} AS {GROUP_COLUMN}, {_TIMESTEP}, "
        f"{_build_recombined(grouping.aggregate)} AS {ANSWER_COLUMN}, true AS {HELD_COLUMN}, "
        f"sum({_COUNTED})::BIGINT AS {COUNT_COLUMN}, NULL::DOUBLE AS {NEGATIVE_COLUMN} "
        f"FROM ({_build_stepped_parts(grouping, leaf)}) AS {_PARTS} GROUP BY {_GROUP}, {_TIMESTEP}"
    )


def _build_folded_stepped(grouping: AggregateGrouping, leaf: StoredLeaf, kept: str = "") -> str:
    """Each group's figure at each timestep, as ``_build_stepped`` answers it, from the two
    parts of a folded answer."""
    return (
        f"SELECT {_GROUP}, {_TIMESTEP}, {_build_recombined(grouping.aggregate)} AS {_FIGURE} "
        f"FROM ({_build_stepped_parts(grouping, leaf, kept)}) AS {_PARTS} "
        f"GROUP BY {_GROUP}, {_TIMESTEP}"
    )


def _build_stepped_parts(grouping: AggregateGrouping, leaf: StoredLeaf, kept: str = "") -> str:
    """The stored cells and the static cells, each as one row for each group and timestep.
    The static figure of a group is the same at every timestep, so it is worked out once
    and repeated over the weighting's rows, which are the timesteps the answer keeps.
    ``kept`` narrows the static groups."""
    partial = _build_partial(grouping.aggregate)
    return (
        f"SELECT {_GROUP}, {_TIMESTEP}, {partial} AS {_PARTIAL}, count(*) AS {_COUNTED} "
        f"FROM {_CELLS} GROUP BY {_GROUP}, {_TIMESTEP} UNION ALL "
        f"SELECT {_STATIC_PART}.{_GROUP}, {_WEIGHTS}.{_TIMESTEP}, {_STATIC_PART}.{_PARTIAL}, "
        f"{_STATIC_PART}.{_COUNTED} FROM ({_build_static_figures(grouping, leaf, kept)}) "
        f"AS {_STATIC_PART} CROSS JOIN {_WEIGHTS}"
    )


def _build_static_figures(grouping: AggregateGrouping, leaf: StoredLeaf, kept: str) -> str:
    partial = _build_partial(grouping.aggregate)
    return (
        f"SELECT {_GROUP}, {partial} AS {_PARTIAL}, count(*) AS {_COUNTED} "
        f"FROM {_build_static(leaf)}{kept} GROUP BY {_GROUP}"
    )


def _build_folded_reduced_over_time(
    plan: AggregatePlan, grouping: AggregateGrouping, leaf: StoredLeaf
) -> str:
    """A group that holds stored cells combines its two parts at each timestep before the
    reduction over time. A group of static cells alone holds one figure at every timestep,
    so it reduces that figure once against the totals of the weighting."""
    stored_groups = f"(SELECT {_GROUP} FROM {_CELLS})"
    mixed = _build_folded_stepped(grouping, leaf, f" WHERE {_GROUP} IN {stored_groups}")
    static = _build_static_figures(grouping, leaf, f" WHERE {_GROUP} NOT IN {stored_groups}")
    return (
        f"{_build_reduced_over_time(plan, grouping, mixed)} UNION ALL "
        f"{_build_static_reduced_over_time(plan, grouping, static)}"
    )


def _build_static_reduced_over_time(
    plan: AggregatePlan, grouping: AggregateGrouping, static: str
) -> str:
    """What ``_build_reduced_over_time`` answers for one figure at every timestep. An
    infinity weighed by zero at one timestep is a NaN there, so the sum is a NaN."""
    figure, totals = f"{_STATIC_PART}.{_FIGURE}", _TOTALS
    summed = f"{figure} * {totals}.{_STEPS}"
    if _is_scaled_by_weighting(plan):
        summed = (
            f"CASE WHEN isinf({figure}) AND {totals}.{_HAS_ZERO_WEIGHT} THEN 'nan'::DOUBLE "
            f"ELSE {figure} * {totals}.{_WEIGHED} END"
        )
    answer, held = summed, "true"
    if grouping.over_time == "mean":
        answer = f"{summed} / nullif({totals}.{_WEIGHED}, 0)"
        held = f"{totals}.{_WEIGHED} > 0"
    figures = (
        f"SELECT {_GROUP}, {_build_recombined(grouping.aggregate)} AS {_FIGURE} "
        f"FROM ({static}) AS {_PARTS} GROUP BY {_GROUP}"
    )
    return (
        f"SELECT {_STATIC_PART}.{_GROUP} AS {GROUP_COLUMN}, NULL::INTEGER AS {_TIMESTEP}, "
        f"{answer} AS {ANSWER_COLUMN}, {held} AS {HELD_COLUMN}, 1::BIGINT AS {COUNT_COLUMN}, "
        f"NULL::DOUBLE AS {NEGATIVE_COLUMN} FROM ({figures}) AS {_STATIC_PART} "
        f"CROSS JOIN {_build_axis_totals()} WHERE {totals}.{_STEPS} > 0"
    )


def _build_folded_count(plan: AggregatePlan, leaf: StoredLeaf) -> str:
    """How many components of each group hold a cell. A component that stores no series
    holds one at every timestep or at none, so it counts once where the answer keeps any
    timestep, and its cells count once for each of them."""
    counted = f"count(DISTINCT ({_build_counted_columns(plan)}))"
    return (
        f"SELECT {_GROUP} AS {GROUP_COLUMN}, NULL::INTEGER AS {_TIMESTEP}, "
        f"sum({_PARTIAL})::DOUBLE AS {ANSWER_COLUMN}, true AS {HELD_COLUMN}, "
        f"sum({_COUNTED})::BIGINT AS {COUNT_COLUMN}, NULL::DOUBLE AS {NEGATIVE_COLUMN} "
        f"FROM (SELECT {_GROUP}, {counted} AS {_PARTIAL}, count(*) AS {_COUNTED} "
        f"FROM {_CELLS} GROUP BY {_GROUP} UNION ALL {_build_count_static_part(leaf)}) "
        f"AS {_PARTS} GROUP BY {_GROUP}"
    )


def _build_count_static_part(leaf: StoredLeaf) -> str:
    part, totals = _STATIC_PART, _TOTALS
    return (
        f"SELECT {part}.{_GROUP}, {part}.{_PARTIAL}, {part}.{_COUNTED} * {totals}.{_STEPS} "
        f"FROM (SELECT {_GROUP}, count(*) AS {_PARTIAL}, count(*) AS {_COUNTED} "
        f"FROM {_build_static(leaf)} GROUP BY {_GROUP}) AS {part} "
        f"CROSS JOIN {_build_axis_totals()} WHERE {totals}.{_STEPS} > 0"
    )


def _build_folded_whole(plan: AggregatePlan, leaf: StoredLeaf) -> str:
    """One number for the whole version, from the stored cells and the static cells. Each
    part answers its scaled sum, its weight and its count of cells, and the extreme where the
    reduction is one, so the reduction combines the parts as it combines cells."""
    reduction = plan.reduction
    assert reduction is not None, "a folded whole formula states its own reduction"
    return (
        f"SELECT NULL::INTEGER AS {GROUP_COLUMN}, NULL::INTEGER AS {_TIMESTEP}, "
        f"{_build_whole_reduction(reduction)} AS {ANSWER_COLUMN}, "
        f"{_build_whole_held(reduction)} AS {HELD_COLUMN}, "
        f"coalesce(sum({_COUNTED}), 0)::BIGINT AS {COUNT_COLUMN}, "
        f"NULL::DOUBLE AS {NEGATIVE_COLUMN} "
        f"FROM ({_build_whole_cell_part(plan)} UNION ALL "
        f"{_build_whole_static_part(plan, leaf)}) AS {_PARTS}"
    )


def _build_whole_cell_part(plan: AggregatePlan) -> str:
    return (
        f"SELECT sum({_VALUE} * {_WEIGHT}) AS {_SUMMED}, sum({_WEIGHT}) AS {_WEIGHED}, "
        f"count(*) AS {_COUNTED}, {_build_extreme(plan.reduction)} AS {_PARTIAL} FROM {_CELLS}"
    )


def _build_whole_static_part(plan: AggregatePlan, leaf: StoredLeaf) -> str:
    """A static cell stands at every timestep, so its sum over time adds its value times
    each timestep's weight. Not times the total weight: an infinity weighed by zero is a
    NaN, as it is in the rows written out."""
    part, weights = _STATIC_PART, _WEIGHTS
    columns = f"{part}.{_SUMMED}, {part}.{_COUNTED}, {part}.{_PARTIAL}"
    summed = f"sum({_VALUE}) AS {_SUMMED}, count(*) AS {_COUNTED}"
    return (
        f"SELECT sum({part}.{_SUMMED} * {weights}.{_WEIGHT}), "
        f"{part}.{_COUNTED} * sum({weights}.{_WEIGHT}), {part}.{_COUNTED} * count(*), "
        f"{part}.{_PARTIAL} FROM (SELECT {summed}, {_build_extreme(plan.reduction)} AS "
        f"{_PARTIAL} FROM {_build_static(leaf)}) AS {part} CROSS JOIN {weights} "
        f"GROUP BY {columns}"
    )


def _build_axis_totals() -> str:
    return (
        f"(SELECT count(*) AS {_STEPS}, sum({_WEIGHT}) AS {_WEIGHED}, "
        f"coalesce(bool_or({_WEIGHT} = 0), false) AS {_HAS_ZERO_WEIGHT} FROM {_WEIGHTS}) "
        f"AS {_TOTALS}"
    )


def _build_partial(aggregate: str) -> str:
    """A part's own figure: the sum a sum or a mean adds the parts up by, and the extreme a
    maximum or a minimum compares them by."""
    return _build_extreme(aggregate) if aggregate in _EXTREMES else f"sum({_VALUE})"


def _build_extreme(reduction: str | None) -> str:
    if reduction not in _EXTREMES:
        return "NULL::DOUBLE"
    return _build_combined(reduction, _COMPONENT)


def _build_recombined(aggregate: str) -> str:
    """The parts' figures combined as ``_build_combined`` combines cells. A part whose
    extreme is a NaN makes the answer a NaN, as one cell holding a NaN does."""
    match aggregate:
        case "sum":
            return f"sum({_PARTIAL})"
        case "mean":
            return f"sum({_PARTIAL}) / nullif(sum({_COUNTED}), 0)"
        case "min":
            return (
                f"CASE WHEN bool_or(isnan({_PARTIAL})) THEN 'nan'::DOUBLE ELSE min({_PARTIAL}) END"
            )
        case _:
            return f"{aggregate}({_PARTIAL})"


def _build_whole_reduction(reduction: str) -> str:
    """The parts combined as ``_build_reduction`` combines cells."""
    match reduction:
        case "sum":
            return f"coalesce(sum({_SUMMED}), 0.0)"
        case "mean":
            return f"sum({_SUMMED}) / nullif(sum({_WEIGHED}), 0)"
        case _:
            return _build_recombined(reduction)


def _build_whole_held(reduction: str) -> str:
    match reduction:
        case "sum":
            return "true"
        case "mean":
            return f"coalesce(sum({_WEIGHED}), 0) > 0"
        case _:
            return f"coalesce(sum({_COUNTED}), 0) > 0"


def _is_scaled_by_weighting(plan: AggregatePlan) -> bool:
    """Whether a reduction over time multiplies each timestep by its weighting. A value
    already in energy takes no weighting, and ``hours`` of 1 or of nothing says that. The
    caller's own reduction reads the same rule from ``Cells.build_sum_scale``, so the two
    must stay in step."""
    return plan.hours not in (1, None)


_STEPPED = "stepped"

_FIGURE = "figure"

_NEGATIVE_FIGURE = "negative_figure"


def _build_reduced_over_time(plan: AggregatePlan, grouping: AggregateGrouping, stepped: str) -> str:
    """One row for each group, with the time axis reduced away here rather than by the
    caller, so the caller holds a row for each group and not a row for each timestep of it.

    Each timestep's figure scales by the weighting unless the value is already an energy,
    which is what ``hours`` of 1 or of nothing says. A mean divides the scaled sum by the
    weighting of the timesteps that held a cell, never by their count. The caller reads
    ``cell_count`` as 1, because one row is one group and nothing folds here."""
    weight = f" * {_WEIGHT}" if _is_scaled_by_weighting(plan) else ""
    summed = f"coalesce(sum({_FIGURE}{weight}), 0.0)"
    negative = (
        f"coalesce(sum({_NEGATIVE_FIGURE}{weight}), 0.0)"
        if grouping.is_split_by_sign
        else "NULL::DOUBLE"
    )
    step, grouped = f"NULL::INTEGER AS {_TIMESTEP}", _GROUP
    if grouping.bucket_starts is not None:
        step, grouped = f"{_BUCKET} AS {_TIMESTEP}", f"{_GROUP}, {_BUCKET}"
    if grouping.over_time == "mean":
        divisor = f"nullif(sum({_WEIGHT}), 0)"
        answer = f"{summed} / {divisor}"
        negative = f"{negative} / {divisor}" if grouping.is_split_by_sign else negative
        held = f"sum({_WEIGHT}) > 0"
    else:
        answer = summed
        held = "true"
    return (
        f"SELECT {_GROUP} AS {GROUP_COLUMN}, {step}, "
        f"{answer} AS {ANSWER_COLUMN}, {held} AS {HELD_COLUMN}, "
        f"1::BIGINT AS {COUNT_COLUMN}, {negative} AS {NEGATIVE_COLUMN} "
        f"FROM ({stepped}) AS {_STEPPED} "
        f"JOIN {_WEIGHTS} USING ({_TIMESTEP}) GROUP BY {grouped}"
    )


def _build_stepped(plan: AggregatePlan, grouping: AggregateGrouping) -> str:
    """Each group's figure at each timestep, which the reduction above reads. A mean over
    the components is taken here, because the mean over time of the sums is not the mean
    over time of the means."""
    columns = [_GROUP, _TIMESTEP, f"({_build_grouped_figure(plan, grouping)}) AS {_FIGURE}"]
    if grouping.is_split_by_sign:
        columns.append(f"({_build_negative(grouping)}) AS {_NEGATIVE_FIGURE}")
    return f"SELECT {', '.join(columns)} FROM {_CELLS} GROUP BY {_GROUP}, {_TIMESTEP}"


def _build_grouped_figure(plan: AggregatePlan, grouping: AggregateGrouping) -> str:
    if grouping.is_split_by_sign:
        return _build_signed_part(">")
    return _build_combined(grouping.aggregate, _build_counted_columns(plan))


def _build_negative(grouping: AggregateGrouping) -> str:
    """The part of a group's number its cells below zero make, which a caller shows apart
    from the part above zero."""
    if not grouping.is_split_by_sign:
        return "NULL::DOUBLE"
    return _build_signed_part("<")


def _build_signed_part(comparator: str) -> str:
    """DuckDB answers ``NaN > 0`` as true, where the caller's arrays leave a NaN out of
    both parts."""
    return (
        f"sum(CASE WHEN {_VALUE} {comparator} 0 AND NOT isnan({_VALUE}) THEN {_VALUE} ELSE 0 END)"
    )


def _is_read_typed(plan: AggregatePlan) -> bool:
    """Whether the cells of the formula itself name each component by its type and its
    name, which they do where one leaf they read holds components of several types."""
    return _has_typed_leaf(_list_read_leaves(plan, plan.aliases))


def _build_counted_columns(plan: AggregatePlan) -> str:
    """What names one component of a count. Two types can hold one name, so a formula
    reading several types counts the type and the name together."""
    if _is_read_typed(plan):
        return f"{_COMPONENT_TYPE}, {_COMPONENT}"
    return _COMPONENT


def _build_combined(aggregate: str, counted: str) -> str:
    """What the caller's own aggregate makes of the components of one group, at one
    timestep. Only held cells reach here, so nothing scales by the weighting: the caller
    reduces over time itself."""
    match aggregate:
        case "sum":
            return f"sum({_VALUE})"
        case "mean":
            return f"sum({_VALUE}) / nullif(count(*), 0)"
        case "count":
            # A component counts once however many of its timesteps hold a cell.
            return f"count(DISTINCT ({counted}))::DOUBLE"
        case "min":
            # numpy answers a NaN wherever it reads one; DuckDB orders a NaN above every
            # number, so its own min skips it and its max already answers it.
            return f"CASE WHEN bool_or(isnan({_VALUE})) THEN 'nan'::DOUBLE ELSE min({_VALUE}) END"
        case _:
            return f"{aggregate}({_VALUE})"


def _build_reduction(reduction: str | None, hours: int | None, once: str | None = None) -> str:
    """A sum scales a power by its timestep's weighting and leaves an energy as it is. A
    mean divides that sum by the weight of every cell it counted, and a count answers that
    weight itself.

    A once-charged part is charged whatever its timestep stands for, so a mean divides
    that part by the number of cells and the rest by the weight.
    """
    scaled = f"{_VALUE} * {_WEIGHT}" if hours == POWER_HOURS else _VALUE
    if reduction == MEASURE_TOTAL:
        return f"sum({scaled})"
    match reduction:
        case "sum":
            return f"coalesce(sum({scaled}), 0.0)"
        case "mean" if once is not None:
            return (
                f"(sum({scaled}) - sum({_ONCE})) / nullif(sum({_WEIGHT}), 0) "
                f"+ sum({_ONCE}) / nullif(count(*), 0)"
            )
        case "mean":
            return f"sum({scaled}) / nullif(sum({_WEIGHT}), 0)"
        case "count":
            return f"coalesce(sum({_WEIGHT}), 0.0)"
        case "min":
            # numpy answers a NaN wherever it reads one; DuckDB orders a NaN above every
            # number, so its own min skips it and its max already answers it.
            return f"CASE WHEN bool_or(isnan({_VALUE})) THEN 'nan'::DOUBLE ELSE min({_VALUE}) END"
        case _:
            return f"{reduction}({_VALUE})"


def _build_held(reduction: str | None) -> str:
    """A sum holds a value whatever it summed, so a sum over nothing is 0, and so does a
    count. A mean holds one only where the cells it counted weigh more than nothing,
    because that weight is what it divides by. Every other reduction over nothing holds
    none."""
    if reduction == MEASURE_TOTAL:
        return f"count({_VALUE}) > 0"
    match reduction:
        case "sum" | "count":
            return "true"
        case "mean":
            return f"coalesce(sum({_WEIGHT}), 0) > 0"
        case _:
            return f"count({_VALUE}) > 0"
