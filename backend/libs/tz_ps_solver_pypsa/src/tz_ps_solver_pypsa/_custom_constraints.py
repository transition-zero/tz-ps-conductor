"""A network's custom constraints, compiled onto the linopy model PyPSA builds, and what the
solve made of each."""

from __future__ import annotations

import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING

import pandas as pd
import xarray as xr
from tz_ps_models import (
    CustomConstraint,
    FailureReason,
    build_constraint_binding_key,
    build_constraint_dual_key,
)
from tz_ps_ports import SolveError
from tz_ps_pypsa.constraints import (
    ComponentValues,
    QuantityKind,
    ResolvedTerm,
    iterate_active_components,
    resolve_linear_constraint,
    select_matches,
)

if TYPE_CHECKING:
    import linopy
    import pypsa

_WEIGHTING = "generators"
"""The snapshot weighting PyPSA's own energy limits sum dispatch with."""

_BINDING_TOLERANCE = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""

_CANCELLED_TOLERANCE = 1e-12
"""Relative to the coefficients that combined, so terms that cancel only up to rounding,
such as ``0.1 + 0.2 - 0.3``, are dropped rather than compiled as a tiny coefficient."""

_VARIABLE_ATTRIBUTES = {("Link", "p0"): "p", ("Link", "p1"): "p"}
"""PyPSA solves a link's flow as one variable, ``p``, which is ``p0``; ``p1`` is minus the
efficiency times it."""


@dataclass(frozen=True)
class _VariableTerm:
    term: ResolvedTerm
    names: tuple[str, ...]


@dataclass(frozen=True)
class CompiledConstraint:
    name: str
    terms: tuple[_VariableTerm, ...]
    sense: str
    right_hand_side: float

    @property
    def model_name(self) -> str:
        return f"Composer-{self.name}"


def compile_constraints(
    network: pypsa.Network, constraints: Sequence[CustomConstraint]
) -> tuple[CompiledConstraint, ...]:
    """Raises ``SolveError`` (``INVALID``) for a constraint holding no decision variable on
    this network, or reading an input that a matched component holds no value of. A
    quantity matching nothing counts as 0."""
    return tuple(_compile(network, constraint) for constraint in constraints)


def _compile(network: pypsa.Network, constraint: CustomConstraint) -> CompiledConstraint:
    resolved = resolve_linear_constraint(constraint.expression)
    if resolved is None:
        raise SolveError(
            FailureReason.INVALID,
            detail=f"Custom constraint `{constraint.name}` does not resolve on PyPSA.",
        )
    combined: dict[tuple[str, str, tuple[str, ...]], _VariableTerm] = {}
    scales: dict[tuple[str, str, tuple[str, ...]], float] = {}
    right_hand_side = resolved.constant
    for term in resolved.terms:
        variables, constant = _split_term(network, constraint.name, term)
        if variables:
            definition = term.definition
            key = (definition.component_type, definition.attribute, variables)
            held = combined.get(key)
            coefficient = term.coefficient + (held.term.coefficient if held else 0.0)
            combined[key] = _VariableTerm(replace(term, coefficient=coefficient), variables)
            scales[key] = scales.get(key, 0.0) + abs(term.coefficient)
        right_hand_side -= term.coefficient * constant
    terms = [
        variable
        for key, variable in combined.items()
        if abs(variable.term.coefficient) > _CANCELLED_TOLERANCE * max(1.0, scales[key])
    ]
    if not terms:
        raise SolveError(
            FailureReason.INVALID,
            detail=(
                f"Custom constraint `{constraint.name}` holds no decision variable: every "
                "quantity in it is fixed or matches nothing, so it cannot constrain the solve."
            ),
        )
    return CompiledConstraint(constraint.name, tuple(terms), resolved.sense.value, right_hand_side)


def _split_term(
    network: pypsa.Network, constraint_name: str, term: ResolvedTerm
) -> tuple[tuple[str, ...], float]:
    """The names of the variables a term sums, and the value of its constants."""
    definition = term.definition
    static = network.components[definition.component_type].static
    matches = select_matches(definition, term.quantity, _iterate_active_rows(static))
    if not matches.constants:
        return matches.variables, 0.0
    if definition.kind is QuantityKind.INPUT:
        return matches.variables, _sum_input(network, constraint_name, term, matches.constants)
    return matches.variables, float(static.loc[list(matches.constants), definition.attribute].sum())


def _iterate_active_rows(static: pd.DataFrame) -> Iterator[tuple[str, ComponentValues]]:
    return iterate_active_components((str(name), row) for name, row in static.iterrows())


def _sum_input(
    network: pypsa.Network, constraint_name: str, term: ResolvedTerm, names: tuple[str, ...]
) -> float:
    """Raises ``SolveError`` (``INVALID``) where a matched component's input has no value,
    which would make the right-hand side NaN and the solver drop the constraint."""
    definition = term.definition
    dense = network.get_switchable_as_dense(definition.component_type, definition.attribute)
    held = dense[list(names)]
    missing = held.isna()
    if missing.to_numpy().any():
        component = missing.any().idxmax()
        snapshot = missing[component].idxmax()
        raise SolveError(
            FailureReason.INVALID,
            detail=(
                f"Custom constraint `{constraint_name}` cannot be held: "
                f"{definition.component_type} `{component}` has no {definition.attribute} "
                f"at timestep `{snapshot}`."
            ),
        )
    weights = network.snapshot_weightings[_WEIGHTING]
    return float(held.mul(weights, axis=0).to_numpy().sum())


def add_compiled_constraints(
    network: pypsa.Network, snapshots: pd.Index, compiled: Sequence[CompiledConstraint]
) -> None:
    """The body of ``extra_functionality``: PyPSA has built the model and not yet solved it."""
    model = network.model
    weights = xr.DataArray(
        network.snapshot_weightings[_WEIGHTING].loc[snapshots].to_numpy(),
        coords={"snapshot": snapshots},
        dims="snapshot",
    )
    for constraint in compiled:
        expressions = [
            _build_expression(network, snapshots, weights, variable)
            for variable in constraint.terms
        ]
        left = expressions[0]
        for expression in expressions[1:]:
            left = left + expression
        model.add_constraints(
            left, constraint.sense, constraint.right_hand_side, name=constraint.model_name
        )


def _build_expression(
    network: pypsa.Network,
    snapshots: pd.Index,
    weights: xr.DataArray,
    variable: _VariableTerm,
) -> linopy.LinearExpression:
    definition = variable.term.definition
    key = (definition.component_type, definition.attribute)
    held = network.model[f"{definition.component_type}-{_VARIABLE_ATTRIBUTES.get(key, key[1])}"]
    names = list(variable.names)
    expression: linopy.LinearExpression
    if definition.kind is QuantityKind.CAPACITY:
        expression = variable.term.coefficient * held.sel(name=names).sum()
        return expression
    flow = held.sel(name=names, snapshot=snapshots) * weights
    if key == ("Link", "p1"):
        flow = flow * -_read_link_efficiency(network, snapshots, names)
    expression = variable.term.coefficient * flow.sum()
    return expression


def _read_link_efficiency(
    network: pypsa.Network, snapshots: pd.Index, names: list[str]
) -> xr.DataArray:
    dense = network.get_switchable_as_dense("Link", "efficiency").loc[snapshots, names]
    return xr.DataArray(
        dense.to_numpy(), coords={"snapshot": snapshots, "name": names}, dims=("snapshot", "name")
    )


def build_constraint_metadata(
    network: pypsa.Network, compiled: Sequence[CompiledConstraint]
) -> dict[str, float | bool]:
    metadata: dict[str, float | bool] = {}
    has_duals = _has_duals(network.model)
    for constraint in compiled:
        held = network.model.constraints[constraint.model_name]
        metadata[build_constraint_binding_key(constraint.name)] = _is_binding(held, constraint)
        dual = _read_dual(held) if has_duals else None
        if dual is not None:
            metadata[build_constraint_dual_key(constraint.name)] = dual
    return metadata


def _has_duals(model: linopy.Model) -> bool:
    """HiGHS reports a dual of 0 for every row of a MILP, which is no dual at all."""
    return not model.type.startswith(("MI", "I"))


def _is_binding(held: linopy.Constraint, constraint: CompiledConstraint) -> bool:
    if constraint.sense == "==":
        return True
    activity = float(held.lhs.solution.item())
    slack = abs(activity - constraint.right_hand_side)
    return slack <= _BINDING_TOLERANCE * max(1.0, abs(constraint.right_hand_side))


def _read_dual(held: linopy.Constraint) -> float | None:
    try:
        dual = float(held.dual.item())
    except AttributeError:
        return None
    return None if math.isnan(dual) else dual
