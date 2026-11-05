"""A network's custom constraints, compiled onto the linopy model PyPSA builds, one row per
aligned cell, and what the solve made of each."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import linopy
import numpy as np
import xarray as xr
from linopy.constants import TERM_DIM
from tz_ps_expressions import ConstraintSyntaxError, ParsedConstraint, parse_constraint
from tz_ps_models import (
    CustomConstraint,
    FailureReason,
    NetworkModel,
    ProblemSeverity,
    build_constraint_binding_key,
    build_constraint_dual_key,
)
from tz_ps_ports import SolveError
from tz_ps_pypsa.constraint_forms import NetworkLookup, list_form_problems

from tz_ps_solver_pypsa._constraint_cells import CellBuilder, build_addition, build_cell_description

if TYPE_CHECKING:
    import pandas as pd
    import pypsa

BINDING_TOLERANCE = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""

_CANCELLED_TOLERANCE = 1e-12
"""Relative to the largest coefficient in the row, so terms that cancel only up to
rounding, such as ``0.1 + 0.2 - 0.3``, are dropped rather than compiled as a tiny
coefficient."""

_NO_VARIABLE = (
    "holds no decision variable: every quantity in it is fixed or matches nothing, so it "
    "cannot constrain the solve"
)


@dataclass(frozen=True)
class CompiledConstraint:
    name: str
    parsed: ParsedConstraint

    @property
    def model_name(self) -> str:
        return f"Composer-{self.name}"


@dataclass(frozen=True)
class CompiledConstraints:
    lookup: NetworkLookup
    constraints: tuple[CompiledConstraint, ...]


@dataclass(frozen=True)
class AddedConstraint:
    name: str
    model_name: str
    sense: str
    component_types: Mapping[str, str]
    """The type of each component a row is for, where the rows have components."""


def compile_constraints(
    model: NetworkModel, constraints: Sequence[CustomConstraint]
) -> CompiledConstraints:
    """Raises ``SolveError`` (``INVALID``) for a constraint the check refuses on this
    network."""
    return CompiledConstraints(
        NetworkLookup(model), tuple(_compile(model, constraint) for constraint in constraints)
    )


def _compile(model: NetworkModel, constraint: CustomConstraint) -> CompiledConstraint:
    try:
        parsed = parse_constraint(constraint.expression)
    except ConstraintSyntaxError as refusal:
        raise SolveError(
            FailureReason.INVALID,
            detail=f"Custom constraint `{constraint.name}` does not resolve on PyPSA.",
        ) from refusal
    errors = [
        message
        for message, _, severity in list_form_problems(model, parsed, with_unset_inputs=False)
        if severity is ProblemSeverity.ERROR
    ]
    if errors:
        raise SolveError(
            FailureReason.INVALID,
            detail=f"Custom constraint `{constraint.name}` does not resolve on PyPSA: {errors[0]}",
        )
    return CompiledConstraint(constraint.name, parsed)


def add_compiled_constraints(
    network: pypsa.Network, snapshots: pd.Index, compiled: CompiledConstraints
) -> tuple[AddedConstraint, ...]:
    """The body of ``extra_functionality``: PyPSA has built the model and not yet solved it."""
    return tuple(
        _add(network, snapshots, compiled.lookup, constraint) for constraint in compiled.constraints
    )


def _add(
    network: pypsa.Network,
    snapshots: pd.Index,
    lookup: NetworkLookup,
    constraint: CompiledConstraint,
) -> AddedConstraint:
    builder = CellBuilder(network, lookup, snapshots, constraint.name)
    left, right = builder.build_aligned(
        builder.build(constraint.parsed.left), builder.build(constraint.parsed.right)
    )
    difference = build_addition(left.value, -right.value)
    if not isinstance(difference, linopy.LinearExpression):
        raise builder.build_error(_NO_VARIABLE)
    expression = _build_without_cancelled(difference)
    has_variable = (expression.vars != -1).any(TERM_DIM)
    if not bool(has_variable.any()):
        raise builder.build_error(_NO_VARIABLE)
    sense = constraint.parsed.sense.value
    broken = _find_broken_fixed_rows(expression.const.where(~has_variable), sense)
    if bool(broken.any()):
        raise builder.build_error(
            f"cannot hold{build_cell_description(broken)}: it holds no decision variable "
            "there, and its fixed values break it"
        )
    network.model.add_constraints(
        expression,
        sense,
        0.0,
        name=constraint.model_name,
        mask=has_variable if has_variable.ndim else None,
    )
    types = left.component_types if left.has_components else right.component_types
    return AddedConstraint(constraint.name, constraint.model_name, sense, types)


def _build_without_cancelled(expression: linopy.LinearExpression) -> linopy.LinearExpression:
    scale = abs(expression.coeffs.fillna(0.0)).max(TERM_DIM)
    simplified = expression.simplify()
    kept = abs(simplified.coeffs) > _CANCELLED_TOLERANCE * np.maximum(1.0, scale)
    data = simplified.data.assign(
        vars=simplified.vars.where(kept, -1), coeffs=simplified.coeffs.where(kept, 0.0)
    )
    return linopy.LinearExpression(data, expression.model)


def _find_broken_fixed_rows(fixed: xr.DataArray, sense: str) -> xr.DataArray:
    """A row with no variable reads ``constant <sense> 0``; NaN marks a row with one."""
    if sense == "<=":
        return fixed > BINDING_TOLERANCE
    if sense == ">=":
        return fixed < -BINDING_TOLERANCE
    return abs(fixed) > BINDING_TOLERANCE


def build_constraint_metadata(
    network: pypsa.Network, added: Sequence[AddedConstraint]
) -> dict[str, float | bool]:
    """Each single-row constraint's dual and whether it binds."""
    metadata: dict[str, float | bool] = {}
    is_dual_kept = has_duals(network.model)
    for constraint in added:
        held = network.model.constraints[constraint.model_name]
        if held.labels.ndim:
            continue
        metadata[build_constraint_binding_key(constraint.name)] = _is_binding(held, constraint)
        dual = read_dual(held) if is_dual_kept else None
        if dual is not None and not math.isnan(float(dual.item())):
            metadata[build_constraint_dual_key(constraint.name)] = float(dual.item())
    return metadata


def has_duals(model: linopy.Model) -> bool:
    """HiGHS reports a dual of 0 for every row of a MILP, which is no dual at all."""
    return not model.type.startswith(("MI", "I"))


def _is_binding(held: linopy.Constraint, constraint: AddedConstraint) -> bool:
    if constraint.sense == "==":
        return True
    activity = float(held.lhs.solution.item())
    right_hand_side = float(held.rhs.item())
    slack = abs(activity - right_hand_side)
    return slack <= BINDING_TOLERANCE * max(1.0, abs(right_hand_side))


def read_dual(held: linopy.Constraint) -> xr.DataArray | None:
    """None where the solver stored no dual for the constraint."""
    try:
        dual: xr.DataArray = held.dual
    except AttributeError:
        return None
    return dual
