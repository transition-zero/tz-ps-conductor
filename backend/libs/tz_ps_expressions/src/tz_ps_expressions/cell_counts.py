"""How many cells an expression reads, which bounds a query and a stored figure alike."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_models import Measure
from tz_ps_models.expressions import Quantity

from tz_ps_expressions._checks import find_declared, list_built_in_expansions
from tz_ps_expressions._dimensions import COMPONENTS
from tz_ps_expressions._tree import Expression, iterate_calls, iterate_references
from tz_ps_expressions.reads import is_over_time
from tz_ps_expressions.value_source import ValueSource

MAX_EXPRESSION_CELLS = 25_000_000
"""What one expression may read: the grid the engine holds in memory while it works the
answer out."""


def calculate_cell_count(
    expression: Expression,
    source: ValueSource,
    *,
    timestep_count: int,
    component_counts: Mapping[str, int],
    is_in_mean: bool = False,
) -> int:
    """Matched components × time steps, summed over the grids the formula reads. A measure
    with no selection counts every component it covers, and a built-in what its formula
    reads. ``is_in_mean`` counts every call as inside a mean over time."""
    total = 0
    by_selection: dict[int, int] = {}
    in_mean = {
        id(inner)
        for call in iterate_calls(expression)
        if call.function == "mean" and call.over != COMPONENTS and call.arguments
        for inner in iterate_calls(call.arguments[0])
    }
    for call in iterate_calls(expression):
        expansions = list_built_in_expansions(source.framework, call)
        if expansions:
            inside = is_in_mean or id(call) in in_mean
            total += sum(
                calculate_cell_count(
                    held,
                    source,
                    timestep_count=timestep_count,
                    component_counts=component_counts,
                    is_in_mean=inside,
                )
                for held in expansions
            )
            if call.arguments:
                by_selection[id(call.arguments[0])] = 0
            continue
        measure = find_declared(source.framework, call.function)
        if measure is None or not measure.is_per_component:
            continue
        grids = measure.grids_read_in_mean if is_in_mean or id(call) in in_mean else None
        width = (
            timestep_count * grids
            if grids is not None
            else timestep_count
            if measure.is_over_time
            else 1
        )
        if call.arguments:
            by_selection[id(call.arguments[0])] = width
        else:
            total += _calculate_component_count(measure, component_counts) * width
    for reference in iterate_references(expression):
        if isinstance(reference, Quantity):
            width = timestep_count if is_over_time(reference, source) else 1
        else:
            width = by_selection.get(id(reference), timestep_count)
        total += len(source.list_matches(reference)) * width
    return total


def _calculate_component_count(measure: Measure, component_counts: Mapping[str, int]) -> int:
    return sum(
        count
        for component_type, count in component_counts.items()
        if _is_covered(measure, component_type)
    )


def _is_covered(measure: Measure, component_type: str) -> bool:
    if measure.component_types is None:
        return True
    return component_type.lower() in {covered.lower() for covered in measure.component_types}


__all__ = ["MAX_EXPRESSION_CELLS", "calculate_cell_count"]
