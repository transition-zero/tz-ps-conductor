from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from tz_ps_files_calliope.custom_constraints import CompiledConstraint
from tz_ps_models import (
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
)

if TYPE_CHECKING:
    import calliope.model
    import xarray as xr

_BINDING_TOLERANCE: Final = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""


@dataclass(frozen=True)
class SolvedConstraint:
    constraint: CompiledConstraint
    binding: xr.DataArray
    """1 where a cell binds and 0 where it does not, over the constraint's ``foreach``."""
    value: xr.DataArray
    """The left side as written, constants and all."""
    slack: xr.DataArray
    """How far ``value`` is from the right-hand side, positive while the cell holds, and 0
    for an equality."""
    dual: xr.DataArray | None
    """None where the solve kept no dual, as for a MILP."""


def read_solved_constraints(
    model: calliope.model.Model, compiled: Sequence[CompiledConstraint]
) -> tuple[SolvedConstraint, ...]:
    return tuple(_read_solved(model, constraint) for constraint in compiled)


def _read_solved(model: calliope.model.Model, constraint: CompiledConstraint) -> SolvedConstraint:
    import numpy as np
    import xarray as xr

    held = model.backend.get_constraint(constraint.model_name, as_backend_objs=True).notnull()
    right = constraint.right_hand_side
    left = model.results[constraint.left_name].astype(np.float64).broadcast_like(held).fillna(0.0)
    if constraint.sense == "==":
        binding = xr.ones_like(left, dtype=np.float64)
        slack = xr.zeros_like(left, dtype=np.float64)
    else:
        binding = (abs(left - right) <= _BINDING_TOLERANCE * max(1.0, abs(right))).astype(
            np.float64
        )
        slack = right - left if constraint.sense == "<=" else left - right
    value = _read_written_left(model, constraint, left)
    dual = model.backend.shadow_prices.get(constraint.model_name).astype(np.float64)
    is_dual_kept = bool(dual.notnull().any()) or not bool(held.any())
    return SolvedConstraint(
        constraint,
        binding.where(held),
        value.where(held),
        slack.where(held),
        dual.where(held) if is_dual_kept else None,
    )


def _read_written_left(
    model: calliope.model.Model, constraint: CompiledConstraint, left: xr.DataArray
) -> xr.DataArray:
    import numpy as np
    import xarray as xr

    written = constraint.written_left
    if written.constant is not None:
        return xr.full_like(left, written.constant)
    if not constraint.has_written_left_apart:
        return left
    held = model.results[constraint.written_left_name].astype(np.float64)
    return held.broadcast_like(left).fillna(0.0)


def build_constraint_metadata(solved: Sequence[SolvedConstraint]) -> dict[str, float | bool]:
    """Each single-row constraint's value, slack and dual, and whether it binds. A MILP has
    no dual: HiGHS marks its duals invalid and Calliope then answers NaN."""
    metadata: dict[str, float | bool] = {}
    for found in solved:
        if found.constraint.foreach:
            continue
        name = found.constraint.name
        metadata[build_constraint_binding_key(name)] = bool(found.binding.item() == 1.0)
        metadata[build_constraint_value_key(name)] = float(found.value.item())
        metadata[build_constraint_slack_key(name)] = float(found.slack.item())
        if found.dual is not None:
            dual = float(found.dual.item())
            if not math.isnan(dual):
                metadata[build_constraint_dual_key(name)] = dual
    return metadata
