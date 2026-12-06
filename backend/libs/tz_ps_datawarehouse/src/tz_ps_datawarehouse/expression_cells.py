"""A plan's answer as the grid of cells a formula shows: one value for each component and
each timestep, or the one number of a formula that states its own reduction."""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
from tz_ps_expression_sql import AggregatePlan, build_grouped_plan
from tz_ps_models.expressions import Cells, Weighting

from tz_ps_datawarehouse.warehouse import AggregateCells

ReadCells = Callable[[AggregatePlan], AggregateCells]
"""One plan answered where the values are kept, as the cells it held."""


def calculate_grid_shape(plan: AggregatePlan) -> tuple[int, int]:
    """The rows and the columns of the grid a plan with no reduction of its own answers."""
    rows = len(plan.components) if plan.has_components else 1
    return rows, plan.timestep_count if plan.has_time else 1


def read_expression_cells(plan: AggregatePlan, read_aggregate: ReadCells) -> Cells:
    if plan.reduction is not None:
        return _build_one_cell(read_aggregate(plan))
    return _build_grid(plan, read_aggregate(_build_cells_plan(plan)))


def _build_cells_plan(plan: AggregatePlan) -> AggregatePlan:
    """One group for each component, so the figure a group answers is that component's own
    cell. A formula whose every reference names one component answers one group."""
    rows, _ = calculate_grid_shape(plan)
    return build_grouped_plan(plan, "sum", tuple(range(len(plan.components))), rows)


def _build_one_cell(answer: AggregateCells) -> Cells:
    """A formula that states its own reduction answers one number, which is one cell with
    no component dimension and no time dimension."""
    found = answer.read_one()
    value = 0.0 if found.value is None else found.value
    return Cells(np.full((1, 1), value), np.full((1, 1), found.is_held), None)


def _build_grid(plan: AggregatePlan, answer: AggregateCells) -> Cells:
    """A component that holds no value answers no row, and stays a row of gaps here, which
    is what the caller reads as holding nothing."""
    values = np.zeros(calculate_grid_shape(plan))
    is_held = np.zeros(values.shape, dtype=np.bool_)
    at_row = np.zeros(len(answer), dtype=np.int64) if answer.group is None else answer.group
    at_column = (
        np.zeros(len(answer), dtype=np.int64) if answer.timestep is None else answer.timestep
    )
    values[at_row, at_column] = answer.values
    is_held[at_row, at_column] = answer.is_held
    return Cells(
        values,
        is_held,
        tuple(key.name for key in plan.components) if plan.has_components else None,
        tuple(key.component_type for key in plan.components) if plan.has_components else (),
        has_time=plan.has_time,
        hours=plan.hours if plan.has_time else None,
        weighting=_build_weighting(plan),
    )


def _build_weighting(plan: AggregatePlan) -> Weighting | None:
    if not plan.has_time:
        return None
    return Weighting(plan.weighting_name, np.asarray(plan.weighting, dtype=np.float64))
