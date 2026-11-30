"""A plan rendered as one statement a warehouse runs over the values it holds. The
statement streams: it builds no grid, and makes one row of numbers whatever the network's
size."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from tz_ps_expression_sql._plan import AggregatePlan, DivisorCheck, GivenLeaf, StoredLeaf

SERIES_TABLE = "expression_series"
"""One row per number of a series the version holds: ``component_type``,
``component_name``, ``attribute``, ``timestep_index`` and ``value``. An implementer must
cover every series the plan names, whether the version keeps it in its document or in
parquet, and must leave out a row holding no number."""

MEASURES_TABLE = "expression_measures"
"""One row per number of a measure the version holds: ``component_type``,
``component_name``, ``name``, ``timestep_index`` and ``value``. ``timestep_index`` is NULL
on the row holding the value's total over the horizon."""

_COMPONENT = "component_name"

_TIMESTEP = "timestep_index"

_CELLS = "cells"

_WEIGHTS = "weights"

_VALUE = "cell_value"

_WEIGHT = "weight"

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
        _build_components(plan, parameters),
        *(_build_given(leaf, plan, parameters) for leaf in plan.given),
        *(_build_stored(leaf, parameters) for leaf in plan.stored),
        _build_weights(plan, parameters),
        _build_cells(plan),
        *(_build_divisor_cells(plan, divisor) for divisor in plan.divisors),
    ]
    return AggregateStatement(
        f"WITH {', '.join(parts)} {_build_answer(plan)}",
        tuple(parameters),
        tuple(divisor.alias for divisor in plan.divisors),
    )


def _build_components(plan: AggregatePlan, parameters: list[object]) -> str:
    parameters.append(list(plan.components))
    return f"components AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT})"


def _build_given(leaf: GivenLeaf, plan: AggregatePlan, parameters: list[object]) -> str:
    """A number the component already holds travels with the statement: there is one per
    component, not one per cell, so the whole column is small."""
    parameters.extend([list(plan.components), list(leaf.numbers)])
    return (
        f"{leaf.alias} AS (SELECT unnest(?::VARCHAR[]) AS {_COMPONENT}, "
        f"unnest(?::DOUBLE[]) AS value)"
    )


def _build_stored(leaf: StoredLeaf, parameters: list[object]) -> str:
    table, column = (MEASURES_TABLE, "name") if leaf.is_measure else (SERIES_TABLE, "attribute")
    parameters.extend([leaf.component_type, leaf.name])
    step = f"{_TIMESTEP} IS NOT NULL" if leaf.is_over_time else f"{_TIMESTEP} IS NULL"
    return (
        f"{leaf.alias} AS (SELECT {_COMPONENT}, {_TIMESTEP}, value FROM {table} "
        f"WHERE lower(component_type) = lower(?) AND {column} = ? AND {step} "
        "AND value IS NOT NULL AND NOT isnan(value))"
    )


def _build_weights(plan: AggregatePlan, parameters: list[object]) -> str:
    """The weighting as one row per timestep. The list arrives whole and is indexed from
    one, so the statement needs no table of its own."""
    parameters.extend([list(plan.weighting), plan.timestep_count])
    return (
        f"{_WEIGHTS} AS (SELECT {_TIMESTEP}, held[{_TIMESTEP} + 1] AS {_WEIGHT} "
        f"FROM (SELECT ?::DOUBLE[] AS held), range(?) AS axis({_TIMESTEP}))"
    )


def _build_cells(plan: AggregatePlan) -> str:
    """One row per held cell. Every join is an inner join, so a cell survives only where
    every value it reads is held, which is how the engine marks a gap."""
    columns = [f"({plan.sql}) AS {_VALUE}", f"{_WEIGHT if plan.has_time else '1.0'} AS {_WEIGHT}"]
    sources = _build_sources(_list_leaves(plan), plan.has_time)
    return (
        f"{_CELLS} AS (SELECT {', '.join(columns)} FROM {sources}{_build_where(plan.conditions)})"
    )


def _build_divisor_cells(plan: AggregatePlan, divisor: DivisorCheck) -> str:
    """The cells this one division reads, which is fewer than the whole formula's: the
    engine refuses from the division's own two sides and the conditions around it."""
    leaves = [leaf for leaf in _list_leaves(plan) if leaf.alias in divisor.aliases]
    sources = _build_sources(leaves, has_time=_has_time(leaves))
    return (
        f"{divisor.alias}_cells AS (SELECT ({divisor.sql}) AS {_VALUE} "
        f"FROM {sources}{_build_where(divisor.conditions)})"
    )


def _build_where(conditions: Sequence[str]) -> str:
    if not conditions:
        return ""
    return f" WHERE {' AND '.join(f'({condition})' for condition in conditions)}"


def _list_leaves(plan: AggregatePlan) -> list[StoredLeaf | GivenLeaf]:
    """A given leaf that stands in for a stored one is read inside it, not beside it."""
    fallbacks = {leaf.fallback for leaf in plan.stored}
    return [*plan.stored, *(leaf for leaf in plan.given if leaf.alias not in fallbacks)]


def _build_sources(leaves: Sequence[StoredLeaf | GivenLeaf], has_time: bool) -> str:
    """The widest leaf leads, so the statement never crosses every component with every
    timestep: an inner join to the rows that exist does that work instead."""
    ordered = _order_leaves(leaves)
    if not ordered:
        return "components"
    sources = [f"{_build_leaf_subquery(ordered[0])} AS {ordered[0].alias}_held"]
    sources.extend(_build_leaf_join(leaf) for leaf in ordered[1:])
    sources.append(f"JOIN components USING ({_COMPONENT})")
    if has_time:
        sources.append(f"JOIN {_WEIGHTS} USING ({_TIMESTEP})")
    return " ".join(sources)


def _order_leaves(leaves: Sequence[StoredLeaf | GivenLeaf]) -> list[StoredLeaf | GivenLeaf]:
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
    held = "" if isinstance(leaf, StoredLeaf) else " WHERE value IS NOT NULL"
    return f"(SELECT {columns}, value AS {leaf.alias} FROM {leaf.alias}{held})"


def _build_leaf_with_fallback(leaf: StoredLeaf, fallback: str) -> str:
    """A component with no stored series takes its one number at every timestep. Only a
    component with no row at all takes it, so the stored rows stream as they are and the
    count of components bounds what the fallback adds."""
    return (
        f"(SELECT {_COMPONENT}, {_TIMESTEP}, value AS {leaf.alias} FROM {leaf.alias} "
        f"UNION ALL SELECT {fallback}.{_COMPONENT}, axis.{_TIMESTEP}, {fallback}.value "
        f"FROM {fallback} CROSS JOIN {_WEIGHTS} AS axis "
        f"WHERE {fallback}.value IS NOT NULL AND {fallback}.{_COMPONENT} NOT IN "
        f"(SELECT DISTINCT {_COMPONENT} FROM {leaf.alias}))"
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
        case _:
            return f"{plan.reduction}({_VALUE})"


def _build_held(plan: AggregatePlan) -> str:
    """A sum holds a value whatever it summed, so a sum over nothing is 0. Every other
    reduction over nothing holds none."""
    return "true" if plan.reduction == "sum" else f"count({_VALUE}) > 0"
