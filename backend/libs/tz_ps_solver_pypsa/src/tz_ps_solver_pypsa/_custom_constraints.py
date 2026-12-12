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
from tz_ps_expressions import (
    ParsedConstraint,
    RollingWindow,
    iterate_calls,
    list_form_problems,
    parse_constraint,
)
from tz_ps_models import (
    ConstraintSyntaxError,
    CustomConstraint,
    FailureReason,
    NetworkModel,
    ProblemSeverity,
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
    build_global_constraint_not_applied_key,
)
from tz_ps_ports import SolveError
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.network_lookup import NetworkLookup

from tz_ps_solver_pypsa._constraint_cells import (
    CellBuilder,
    Value,
    build_addition,
    build_cell_description,
)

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

_EQUALITY = frozenset({"==", "="})
"""linopy spells an equality ``=`` once the model holds it."""

_GLOBAL_CONSTRAINT = "GlobalConstraint"
_PRIMARY_ENERGY = "primary_energy"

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
        return f"Conductor-{self.name}"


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
    written_left: Value
    """The left side as written, constants and all. The model's row holds every variable on
    the left and every constant on the right, so its left side is not this one."""
    has_overlapping_rows: bool
    """A timestep counts in several rows of a rolling window, so the rows have no total."""


def compile_constraints(
    model: NetworkModel, constraints: Sequence[CustomConstraint]
) -> CompiledConstraints:
    """Raises ``SolveError`` (``INVALID``) for a constraint the check refuses on this
    network."""
    framework = PyPSAFramework()
    return CompiledConstraints(
        NetworkLookup(model),
        tuple(_compile(model, constraint, framework) for constraint in constraints),
    )


def _compile(
    model: NetworkModel, constraint: CustomConstraint, framework: PyPSAFramework
) -> CompiledConstraint:
    try:
        parsed = parse_constraint(constraint.expression)
    except ConstraintSyntaxError as refusal:
        raise SolveError(
            FailureReason.INVALID,
            detail=f"Custom constraint `{constraint.name}` does not resolve on PyPSA.",
        ) from refusal
    errors = [
        problem.message
        for problem in list_form_problems(
            parsed, NetworkLookup.build_without_series(model), framework
        )
        if problem.severity is ProblemSeverity.ERROR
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
    is_rolling = any(
        isinstance(call.window, RollingWindow) for call in iterate_calls(constraint.parsed)
    )
    return AddedConstraint(
        constraint.name, constraint.model_name, sense, types, left.value, is_rolling
    )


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
    """Each single-row constraint's value, slack and dual, and whether it binds."""
    metadata: dict[str, float | bool] = {}
    is_dual_kept = has_duals(network.model)
    for constraint in added:
        held = network.model.constraints[constraint.model_name]
        if held.labels.ndim:
            continue
        metadata.update(
            _build_row_metadata(
                held,
                constraint.name,
                calculate_value(held, constraint),
                is_dual_kept,
                is_global=False,
            )
        )
    return metadata


def build_global_constraint_metadata(network: pypsa.Network) -> dict[str, float | bool | str]:
    """Each GlobalConstraint's value, slack and dual, and whether it binds. PyPSA adds no
    row for one that nothing in the network falls under, and that one reports why."""
    metadata: dict[str, float | bool | str] = {}
    is_dual_kept = has_duals(network.model)
    for name in network.global_constraints.index:
        model_name = f"{_GLOBAL_CONSTRAINT}-{name}"
        if model_name not in network.model.constraints:
            metadata[build_global_constraint_not_applied_key(str(name))] = (
                _build_not_applied_detail(network, name)
            )
            continue
        held = network.model.constraints[model_name]
        if held.labels.ndim:
            continue
        metadata.update(
            _build_row_metadata(held, str(name), held.lhs.solution, is_dual_kept, is_global=True)
        )
    return metadata


def _build_not_applied_detail(network: pypsa.Network, name: str) -> str:
    held = network.global_constraints.loc[name]
    if held["type"] == _PRIMARY_ENERGY:
        attribute = str(held["carrier_attribute"])
        counted = network.carriers.get(attribute)
        if counted is None or not bool((counted.fillna(0.0) != 0).any()):
            return f"No carrier has a {attribute} other than 0."
    return "Nothing in the network falls under it."


def _build_row_metadata(
    held: linopy.Constraint, name: str, value: xr.DataArray, is_dual_kept: bool, *, is_global: bool
) -> dict[str, float | bool]:
    sense = str(held.sign.item())
    compiled = held.lhs.solution
    metadata: dict[str, float | bool] = {
        build_constraint_binding_key(name, is_global=is_global): bool(
            calculate_binding(compiled, held.rhs, sense).item()
        ),
        build_constraint_value_key(name, is_global=is_global): float(value.item()),
        build_constraint_slack_key(name, is_global=is_global): float(
            calculate_slack(compiled, held.rhs, sense).item()
        ),
    }
    dual = read_dual(held) if is_dual_kept else None
    if dual is not None and not math.isnan(float(dual.item())):
        metadata[build_constraint_dual_key(name, is_global=is_global)] = float(dual.item())
    return metadata


def has_duals(model: linopy.Model) -> bool:
    """HiGHS reports a dual of 0 for every row of a MILP, which is no dual at all."""
    return not model.type.startswith(("MI", "I"))


def calculate_value(held: linopy.Constraint, constraint: AddedConstraint) -> xr.DataArray:
    """The left side as written at the solution, over the row's cells."""
    left = constraint.written_left
    solved = left.solution if isinstance(left, linopy.LinearExpression) else left
    return solved.broadcast_like(held.labels)


def calculate_binding(
    value: xr.DataArray, right_hand_side: xr.DataArray, sense: str
) -> xr.DataArray:
    """1 where the cell binds and 0 where it does not. An equality always binds."""
    if sense in _EQUALITY:
        return xr.ones_like(value, dtype=np.float64)
    slack = abs(value - right_hand_side)
    return (slack <= BINDING_TOLERANCE * np.maximum(1.0, abs(right_hand_side))).astype(np.float64)


def calculate_slack(value: xr.DataArray, right_hand_side: xr.DataArray, sense: str) -> xr.DataArray:
    """How far ``value`` is from its bound, positive while the constraint holds, and 0 for
    an equality, which always binds."""
    if sense in _EQUALITY:
        return xr.zeros_like(value, dtype=np.float64)
    if sense == "<=":
        return right_hand_side - value
    return value - right_hand_side


def read_dual(held: linopy.Constraint) -> xr.DataArray | None:
    """None where the solver stored no dual for the constraint."""
    try:
        dual: xr.DataArray = held.dual
    except AttributeError:
        return None
    return dual
