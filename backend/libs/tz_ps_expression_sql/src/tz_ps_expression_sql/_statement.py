"""A plan rendered as one statement a warehouse runs over the values it holds. The
statement streams: it builds no grid, and makes one row of numbers whatever the network's
size."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from tz_ps_expression_sql._plan import (
    AggregateGrouping,
    AggregatePlan,
    DivisorCheck,
    GivenLeaf,
    StoredLeaf,
    TimestepLeaf,
)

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
timestep: a framework writes a branch's flow once for each bus it connects, and the engine
reads their sum. The adding belongs to the implementer, which knows how many of its rows
carry a port, because a statement that added them itself would hold one group for every
component and timestep of the network.

A row holding no number is a gap, as one of a series is: a total leaves it out, a mean
divides by the cells it counted, and a maximum answers nothing where every cell is a gap.

A component that holds a measure's total over the horizon must hold that measure's rows
over time as well. The engine repeats such a total over every timestep, where one aggregate
reads no cell, so an implementer refuses that read rather than answering a different number.

Two rows of one component, bus and timestep are refused only where the implementer adds no
rows up. The engine adds them, so an implementer that already adds a component's port rows
together adds a repeated row the same way, and nothing is left to refuse.
"""

_COMPONENT = "component_name"

_TIMESTEP = "timestep_index"

_TARGET = "target_name"

_CELLS = "cells"

_WEIGHTS = "weights"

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
    several of these numbers into one divides a mean by. ``negative`` is the part of the
    number its cells below zero make, and is null where the plan does not split by sign.
    """

    sql: str
    parameters: tuple[object, ...]
    divisor_columns: tuple[str, ...]


def build_aggregate_statement(plan: AggregatePlan) -> AggregateStatement:
    parameters: list[object] = []
    parts = [
        _build_components(
            _COMPONENTS,
            plan.components if plan.has_components else None,
            parameters,
            plan.grouping,
        ),
        *(_build_given(leaf, parameters) for leaf in plan.given),
        *(_build_stored(leaf, parameters) for leaf in plan.stored),
        *(_build_by_timestep(leaf, plan.timestep_count, parameters) for leaf in plan.by_timestep),
        _build_weights(plan, parameters),
        _build_cells(plan),
        *(_build_divisor_cells(plan, divisor, parameters) for divisor in plan.divisors),
    ]
    return AggregateStatement(
        f"WITH {', '.join(parts)} {_build_answer(plan)}",
        tuple(parameters),
        tuple(divisor.alias for divisor in plan.divisors),
    )


def build_empty_series_select() -> str:
    """An empty stand-in for ``SERIES_TABLE``, for a version holding none of the series the
    plan names."""
    return _build_empty_select(("component_type", _COMPONENT, "attribute"))


def build_empty_measures_select() -> str:
    """An empty stand-in for ``MEASURES_TABLE``, for a version that holds no measure, a
    warehouse that keeps none, or a formula that names none."""
    return _build_empty_select(("component_type", _COMPONENT, "name"))


def _build_empty_select(names: Sequence[str]) -> str:
    columns = [f"NULL::VARCHAR AS {name}" for name in names]
    columns.extend([f"NULL::INTEGER AS {_TIMESTEP}", "NULL::DOUBLE AS value"])
    return f"SELECT {', '.join(columns)} WHERE false"


def _build_components(
    alias: str,
    components: Sequence[str] | None,
    parameters: list[object],
    grouping: AggregateGrouping | None = None,
) -> str:
    """The components the answer covers, with the group each one belongs to where the
    caller reduces the formula itself. There is one row per component, not one per cell,
    so the whole column is small.

    None is the formula whose every reference names one component: it answers one value
    the components share, so it carries one anonymous row and no leaf joins on it. The
    caller still groups such a formula, into the one group that row belongs to.
    """
    if components is None:
        group = "" if grouping is None else f", 0::INTEGER AS {_GROUP}"
        return f"{alias} AS (SELECT NULL::VARCHAR AS {_COMPONENT}{group})"
    parameters.append(list(components))
    if grouping is None:
        return f"{alias} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT})"
    parameters.append(list(grouping.codes))
    return (
        f"{alias} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT}, "
        f"unnest(?::INTEGER[]) AS {_GROUP})"
    )


def _build_given(leaf: GivenLeaf, parameters: list[object]) -> str:
    """A number the component already holds travels with the statement: there is one per
    component, not one per cell, so the whole column is small."""
    parameters.extend([list(leaf.components), list(leaf.numbers)])
    return (
        f"{leaf.alias} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT}, "
        f"unnest(?::DOUBLE[]) AS value)"
    )


def _build_stored(leaf: StoredLeaf, parameters: list[object]) -> str:
    """A series' gaps stay in, so a leaf that falls back can tell a series of nothing but
    gaps from a component that stores no series. That leaf takes a second part naming the
    components the version stores it for: reading its own rows again instead would make
    DuckDB hold every one of them."""
    table, column = (MEASURES_TABLE, "name") if leaf.is_measure else (SERIES_TABLE, "attribute")
    step = f"{_TIMESTEP} IS NOT NULL" if leaf.is_over_time else f"{_TIMESTEP} IS NULL"
    held = f"WHERE lower(component_type) = lower(?) AND {column} = ? AND {step}"
    parameters.extend([leaf.component_type, leaf.name])
    parts = [f"{leaf.alias} AS (SELECT {_COMPONENT}, {_TIMESTEP}, value FROM {table} {held})"]
    if leaf.targets is not None:
        parameters.extend([list(leaf.components), list(leaf.targets)])
        parts.append(
            f"{_build_targets(leaf)} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT}, "
            f"unnest(?::VARCHAR[]) AS {_TARGET})"
        )
    if leaf.fallback is not None:
        parameters.extend([leaf.component_type, leaf.name])
        parts.append(f"{_build_names(leaf)} AS ({_build_stored_names(leaf, table, held)})")
    return ", ".join(parts)


def _build_stored_names(leaf: StoredLeaf, table: str, held: str) -> str:
    """The components the version stores this leaf's series for, which a step reads
    through its targets: a component whose target stores one does not fall back."""
    stored = f"SELECT DISTINCT {_COMPONENT} FROM {table} {held}"
    if leaf.targets is None:
        return stored
    return (
        f"SELECT DISTINCT targets.{_COMPONENT} FROM ({stored}) AS stored "
        f"JOIN {_build_targets(leaf)} AS targets ON targets.{_TARGET} = stored.{_COMPONENT}"
    )


def _build_targets(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_targets"


def _build_names(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_names"


def _build_by_timestep(leaf: TimestepLeaf, timestep_count: int, parameters: list[object]) -> str:
    """One value per timestep that every component shares. The list arrives whole and is
    indexed from one, as the weighting is."""
    parameters.extend([list(leaf.numbers), timestep_count])
    return (
        f"{leaf.alias} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS value "
        f"FROM (SELECT ?::DOUBLE[] AS held), range(?) AS axis({_TIMESTEP}))"
    )


def _build_weights(plan: AggregatePlan, parameters: list[object]) -> str:
    """The weighting as one row per timestep. The list arrives whole and is indexed from
    one."""
    parameters.extend([list(plan.weighting), plan.timestep_count])
    return (
        f"{_WEIGHTS} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS {_WEIGHT} "
        f"FROM (SELECT ?::DOUBLE[] AS held), range(?) AS axis({_TIMESTEP}))"
    )


def _build_cells(plan: AggregatePlan) -> str:
    """One row per held cell. Every join is an inner join, so a cell survives only where
    every value it reads is held, which is how the engine marks a gap."""
    columns = [f"({plan.sql}) AS {_VALUE}", f"{_WEIGHT if plan.has_time else '1.0'} AS {_WEIGHT}"]
    if plan.grouping is not None:
        columns.insert(0, _GROUP)
        if plan.has_time:
            columns.insert(1, _TIMESTEP)
        if plan.grouping.aggregate == _COUNT:
            # A count answers how many components a group holds, so the cell names its own.
            columns.append(_COMPONENT)
    sources = _build_sources(_list_leaves(plan), _COMPONENTS, plan.has_time, plan.by_timestep)
    return (
        f"{_CELLS} AS (SELECT {', '.join(columns)} FROM {sources}{_build_where(plan.conditions)})"
    )


def _build_divisor_cells(
    plan: AggregatePlan, divisor: DivisorCheck, parameters: list[object]
) -> str:
    """The cells this one division reads, which are not the whole formula's: the engine
    lines the division's two sides up with each other alone, and refuses from those cells
    and the conditions that leave one out."""
    leaves = [leaf for leaf in _list_leaves(plan) if leaf.alias in divisor.aliases]
    shared = [leaf for leaf in plan.by_timestep if leaf.alias in divisor.aliases]
    if not leaves and not shared:
        return _build_scalar_divisor_cells(divisor)
    components = f"{divisor.alias}_components"
    held = _build_components(components, divisor.components, parameters)
    sources = _build_sources(
        leaves, components, has_time=_has_time(leaves) or bool(shared), by_timestep=shared
    )
    return (
        f"{held}, {divisor.alias}_cells AS (SELECT ({divisor.sql}) AS {_VALUE} "
        f"FROM {sources}{_build_where(divisor.conditions)})"
    )


def _build_scalar_divisor_cells(divisor: DivisorCheck) -> str:
    """A division between two numbers reads no component, so it is one cell of its own
    whatever the formula's own components are, and the engine refuses it the same way. Its
    conditions read no component either, because one that read a leaf would put the
    division on the joined path above, so they go in a WHERE with no table under it."""
    return (
        f"{divisor.alias}_cells AS (SELECT ({divisor.sql}) AS {_VALUE}"
        f"{_build_where(divisor.conditions)})"
    )


def _build_where(conditions: Sequence[str]) -> str:
    if not conditions:
        return ""
    return f" WHERE {' AND '.join(f'({condition})' for condition in conditions)}"


def _list_leaves(plan: AggregatePlan) -> list[StoredLeaf | GivenLeaf]:
    """A given leaf that stands in for a stored one is read inside it, not beside it."""
    return [*plan.stored, *(leaf for leaf in plan.given if not leaf.is_fallback)]


def _build_sources(
    leaves: Sequence[StoredLeaf | GivenLeaf],
    components: str,
    has_time: bool,
    by_timestep: Sequence[TimestepLeaf] = (),
) -> str:
    """The widest leaf leads, so the statement never crosses every component with every
    timestep: an inner join to the rows that exist does that work instead. A value every
    component shares leads only where no other leaf can, because it holds one row per
    timestep and crossing it with the components is the widest join there is."""
    ordered = _list_leaves_widest_first(leaves)
    shared = list(by_timestep)
    leads_with_time = _has_time(ordered) or (not ordered and bool(shared))
    if ordered:
        sources = [f"{_build_leaf_subquery(ordered[0])} AS {ordered[0].alias}_held"]
        sources.extend(_build_leaf_join(leaf) for leaf in ordered[1:])
        sources.append(f"JOIN {components} USING ({_COMPONENT})")
    elif shared:
        sources = [f"{_build_shared_subquery(shared[0])} AS {shared[0].alias}_held"]
        shared = shared[1:]
        sources.append(f"CROSS JOIN {components}")
    else:
        sources = [components]
    if has_time:
        sources.append(_build_weights_join(leading=leads_with_time))
    sources.extend(
        f"JOIN {_build_shared_subquery(leaf)} AS {leaf.alias}_held USING ({_TIMESTEP})"
        for leaf in shared
    )
    return " ".join(sources)


def _build_weights_join(*, leading: bool) -> str:
    """The timestep axis comes from the leading leaf where it has one, and from the
    weighting itself where no leaf carries it."""
    if leading:
        return f"JOIN {_WEIGHTS} USING ({_TIMESTEP})"
    return f"CROSS JOIN {_WEIGHTS}"


def _build_shared_subquery(leaf: TimestepLeaf) -> str:
    return f"(SELECT {_TIMESTEP}, value AS {leaf.alias} FROM {leaf.alias} WHERE value IS NOT NULL)"


def _list_leaves_widest_first(
    leaves: Sequence[StoredLeaf | GivenLeaf],
) -> list[StoredLeaf | GivenLeaf]:
    return [leaf for leaf in leaves if _is_over_time(leaf)] + [
        leaf for leaf in leaves if not _is_over_time(leaf)
    ]


def _is_over_time(leaf: StoredLeaf | GivenLeaf) -> bool:
    return isinstance(leaf, StoredLeaf) and leaf.is_over_time


def _has_time(leaves: Sequence[StoredLeaf | GivenLeaf]) -> bool:
    return any(_is_over_time(leaf) for leaf in leaves)


def _build_leaf_join(leaf: StoredLeaf | GivenLeaf) -> str:
    return (
        f"JOIN {_build_leaf_subquery(leaf)} AS {leaf.alias}_held "
        f"USING ({_build_leaf_columns(leaf)})"
    )


def _build_leaf_subquery(leaf: StoredLeaf | GivenLeaf) -> str:
    if isinstance(leaf, StoredLeaf) and leaf.fallback is not None:
        return f"({_build_stored_rows(leaf)} {_build_fallback_rows(leaf, leaf.fallback)})"
    if isinstance(leaf, StoredLeaf):
        return f"({_build_stored_rows(leaf)})"
    return f"(SELECT {_COMPONENT}, value AS {leaf.alias} FROM {leaf.alias} WHERE value IS NOT NULL)"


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
    nothing but gaps holds nothing, as the engine reads it. The stored rows stream as they
    are, and the count of components bounds what the fallback adds."""
    return (
        f"UNION ALL SELECT {fallback}.{_COMPONENT}, axis.{_TIMESTEP}, {fallback}.value "
        f"FROM {fallback} CROSS JOIN {_WEIGHTS} AS axis "
        f"WHERE {fallback}.value IS NOT NULL AND {fallback}.{_COMPONENT} NOT IN "
        f"(SELECT {_COMPONENT} FROM {_build_names(leaf)})"
    )


def _build_leaf_columns(leaf: StoredLeaf | GivenLeaf) -> str:
    return f"{_COMPONENT}, {_TIMESTEP}" if _is_over_time(leaf) else _COMPONENT


def _build_answer(plan: AggregatePlan) -> str:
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
        f"LEFT JOIN ({_build_answered(plan)}) AS answered ON true"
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


def _build_answered(plan: AggregatePlan) -> str:
    if plan.grouping is None:
        return (
            f"SELECT NULL::INTEGER AS {GROUP_COLUMN}, NULL::INTEGER AS {_TIMESTEP}, "
            f"{_build_reduction(plan)} AS {ANSWER_COLUMN}, {_build_held(plan)} AS {HELD_COLUMN}, "
            f"0::BIGINT AS {COUNT_COLUMN}, NULL::DOUBLE AS {NEGATIVE_COLUMN} FROM {_CELLS}"
        )
    grouping = plan.grouping
    is_by_step = plan.has_time and grouping.aggregate != _COUNT
    step = _TIMESTEP if is_by_step else f"NULL::INTEGER AS {_TIMESTEP}"
    grouped = f"{_GROUP}, {_TIMESTEP}" if is_by_step else _GROUP
    return (
        f"SELECT {_GROUP} AS {GROUP_COLUMN}, {step}, "
        f"{_build_combined(grouping.aggregate)} AS {ANSWER_COLUMN}, "
        f"true AS {HELD_COLUMN}, count(*) AS {COUNT_COLUMN}, "
        f"{_build_negative(grouping)} AS {NEGATIVE_COLUMN} "
        f"FROM {_CELLS} GROUP BY {grouped}"
    )


def _build_negative(grouping: AggregateGrouping) -> str:
    """The part of a group's number its cells below zero make, which a caller shows apart
    from the rest. The whole number stays in ``answer``, so the two fold together however
    many groups the caller puts into one."""
    if not grouping.is_split_by_sign:
        return "NULL::DOUBLE"
    return f"sum(CASE WHEN {_VALUE} < 0 THEN {_VALUE} ELSE 0 END)"


def _build_combined(aggregate: str) -> str:
    """What the caller's own aggregate makes of the components of one group, at one
    timestep. Only held cells reach here, so nothing scales by the weighting: the caller
    reduces over time itself."""
    match aggregate:
        case "sum":
            return f"sum({_VALUE})"
        case "count":
            # A component counts once however many of its timesteps hold a cell.
            return f"count(DISTINCT {_COMPONENT})::DOUBLE"
        case "min":
            # numpy answers a NaN wherever it reads one; DuckDB orders a NaN above every
            # number, so its own min skips it and its max already answers it.
            return f"CASE WHEN bool_or(isnan({_VALUE})) THEN 'nan'::DOUBLE ELSE min({_VALUE}) END"
        case _:
            return f"{aggregate}({_VALUE})"


def _build_reduction(plan: AggregatePlan) -> str:
    """A sum scales a power by its timestep's weighting and leaves an energy as it is. A
    mean divides that sum by the weight of every cell it counted, as the engine does."""
    scaled = f"{_VALUE} * {_WEIGHT}" if plan.hours == 0 else _VALUE
    match plan.reduction:
        case "sum":
            return f"coalesce(sum({scaled}), 0.0)"
        case "mean":
            return f"sum({scaled}) / nullif(sum({_WEIGHT}), 0)"
        case "min":
            # numpy answers a NaN wherever it reads one; DuckDB orders a NaN above every
            # number, so its own min skips it and its max already answers it.
            return f"CASE WHEN bool_or(isnan({_VALUE})) THEN 'nan'::DOUBLE ELSE min({_VALUE}) END"
        case _:
            return f"{plan.reduction}({_VALUE})"


def _build_held(plan: AggregatePlan) -> str:
    """A sum holds a value whatever it summed, so a sum over nothing is 0. A mean holds one
    only where the cells it counted weigh more than nothing, because that weight is what it
    divides by. Every other reduction over nothing holds none."""
    match plan.reduction:
        case "sum":
            return "true"
        case "mean":
            return f"coalesce(sum({_WEIGHT}), 0) > 0"
        case _:
            return f"count({_VALUE}) > 0"
