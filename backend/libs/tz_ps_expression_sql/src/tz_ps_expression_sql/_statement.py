"""A plan rendered as one statement a warehouse runs over the values it holds. The
statement streams: it builds no grid, and makes one row of numbers whatever the network's
size."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from tz_ps_expression_sql._plan import AggregatePlan, DivisorCheck, GivenLeaf, StoredLeaf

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

An implementer must also give one row for every timestep each component holds the measure
at. The engine reads a measure a component holds at all as held at every timestep, so it
answers a NaN where a group has a gap, and repeats a total over time for a group that holds
a total alone. The statement reads neither of those, so a version whose rows are not dense
answers a number where the engine answers a NaN. Both writers of this repository are dense:
``tz_ps_solver_pypsa`` reindexes over every snapshot and fills zero, and
``tz_ps_solver_calliope`` writes one whole grid through ``np.nan_to_num``.

A NaN value is a number here, not a gap, because that is how the engine reads a measure.
"""

_COMPONENT = "component_name"

_TIMESTEP = "timestep_index"

_CELLS = "cells"

_WEIGHTS = "weights"

_COMPONENTS = "components"

_VALUE = "cell_value"

_WEIGHT = "weight"

_HELD = "value IS NOT NULL AND NOT isnan(value)"

ANSWER_COLUMN = "answer"

HELD_COLUMN = "is_held"


@dataclass(frozen=True)
class AggregateStatement:
    """``sql`` answers one row. ``answer`` holds the number, ``is_held`` whether the
    formula held any cell at all, and one column per divisor says whether any cell it
    aggregated divided by zero."""

    sql: str
    parameters: tuple[object, ...]
    divisor_columns: tuple[str, ...]


def build_aggregate_statement(plan: AggregatePlan) -> AggregateStatement:
    parameters: list[object] = []
    parts = [
        _build_components(_COMPONENTS, plan.components, parameters),
        *(_build_given(leaf, parameters) for leaf in plan.given),
        *(_build_stored(leaf, parameters) for leaf in plan.stored),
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


def _build_components(alias: str, components: Sequence[str], parameters: list[object]) -> str:
    parameters.append(list(components))
    return f"{alias} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT})"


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
    rows = f"{leaf.alias} AS (SELECT {_COMPONENT}, {_TIMESTEP}, value FROM {table} {held})"
    if leaf.fallback is None:
        return rows
    parameters.extend([leaf.component_type, leaf.name])
    return f"{rows}, {_build_names(leaf)} AS (SELECT DISTINCT {_COMPONENT} FROM {table} {held})"


def _build_names(leaf: StoredLeaf) -> str:
    return f"{leaf.alias}_names"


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
    sources = _build_sources(_list_leaves(plan), _COMPONENTS, plan.has_time)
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
    if not leaves:
        return _build_scalar_divisor_cells(divisor)
    components = f"{divisor.alias}_components"
    held = _build_components(components, divisor.components, parameters)
    sources = _build_sources(leaves, components, has_time=_has_time(leaves))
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
    fallbacks = {leaf.fallback for leaf in plan.stored}
    return [*plan.stored, *(leaf for leaf in plan.given if leaf.alias not in fallbacks)]


def _build_sources(
    leaves: Sequence[StoredLeaf | GivenLeaf], components: str, has_time: bool
) -> str:
    """The widest leaf leads, so the statement never crosses every component with every
    timestep: an inner join to the rows that exist does that work instead."""
    ordered = _list_leaves_widest_first(leaves)
    if not ordered:
        return components
    sources = [f"{_build_leaf_subquery(ordered[0])} AS {ordered[0].alias}_held"]
    sources.extend(_build_leaf_join(leaf) for leaf in ordered[1:])
    sources.append(f"JOIN {components} USING ({_COMPONENT})")
    if has_time:
        sources.append(f"JOIN {_WEIGHTS} USING ({_TIMESTEP})")
    return " ".join(sources)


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
        return _build_leaf_with_fallback(leaf, leaf.fallback)
    columns = _build_leaf_columns(leaf)
    held = _build_held_value(leaf)
    return f"(SELECT {columns}, value AS {leaf.alias} FROM {leaf.alias} WHERE {held})"


def _build_held_value(leaf: StoredLeaf | GivenLeaf) -> str:
    """The engine holds a series cell by ``~isnan``, and holds a measure cell wherever the
    component holds that measure at all, NaN or not. So a NaN is a gap in a series and a
    number in a measure."""
    if isinstance(leaf, StoredLeaf) and leaf.is_measure:
        return "value IS NOT NULL"
    return _HELD if isinstance(leaf, StoredLeaf) else "value IS NOT NULL"


def _build_leaf_with_fallback(leaf: StoredLeaf, fallback: str) -> str:
    """A component that stores no series takes its one number at every timestep. Only a
    component with no row at all takes it, gap rows included, so a stored series of
    nothing but gaps holds nothing, as the engine reads it. The stored rows stream as they
    are, and the count of components bounds what the fallback adds."""
    return (
        f"(SELECT {_COMPONENT}, {_TIMESTEP}, value AS {leaf.alias} FROM {leaf.alias} "
        f"WHERE {_HELD} "
        f"UNION ALL SELECT {fallback}.{_COMPONENT}, axis.{_TIMESTEP}, {fallback}.value "
        f"FROM {fallback} CROSS JOIN {_WEIGHTS} AS axis "
        f"WHERE {fallback}.value IS NOT NULL AND {fallback}.{_COMPONENT} NOT IN "
        f"(SELECT {_COMPONENT} FROM {_build_names(leaf)}))"
    )


def _build_leaf_columns(leaf: StoredLeaf | GivenLeaf) -> str:
    return f"{_COMPONENT}, {_TIMESTEP}" if _is_over_time(leaf) else _COMPONENT


def _build_answer(plan: AggregatePlan) -> str:
    """Each division reads its own cells, so each one aggregates separately. Every part is
    an aggregate with no grouping, so each answers one row and the whole answers one."""
    parts = [
        f"(SELECT {_build_reduction(plan)} AS {ANSWER_COLUMN}, "
        f"{_build_held(plan)} AS {HELD_COLUMN} FROM {_CELLS}) AS reduced"
    ]
    parts.extend(
        f"CROSS JOIN (SELECT coalesce(bool_or({_VALUE} = 0), false) AS {divisor.alias} "
        f"FROM {divisor.alias}_cells) AS {divisor.alias}_found"
        for divisor in plan.divisors
    )
    return f"SELECT * FROM {' '.join(parts)}"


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
