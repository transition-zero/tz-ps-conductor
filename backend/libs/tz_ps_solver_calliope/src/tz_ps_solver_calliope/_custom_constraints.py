"""A network's custom constraints, compiled to a Calliope maths file applied after the
network's own, and what the solve made of each."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from tz_ps_calliope.constraints import (
    TIMESTEPS,
    QuantityKind,
    ResolvedTerm,
    list_variable_entries,
    resolve_linear_constraint,
    select_matches,
)
from tz_ps_models import (
    CustomConstraint,
    FailureReason,
    NetworkModel,
    build_constraint_binding_key,
    build_constraint_dual_key,
)
from tz_ps_ports import SolveError

if TYPE_CHECKING:
    import calliope.model

MATH_NAME: Final = "composer_constraints"
"""The maths name the compiled file is applied under, after every file of `Global.math`."""

_WEIGHTS: Final = "timestep_weights"

_BINDING_TOLERANCE: Final = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""


@dataclass(frozen=True)
class _CompiledTerm:
    coefficient: float
    variable: str
    weighted: bool
    slices: tuple[tuple[str, tuple[str, ...]], ...]
    """Each filtered dimension and the labels its matches hold. Calliope refuses a label its
    dimension lacks, so only labels a match holds are named."""


@dataclass(frozen=True)
class CompiledConstraint:
    name: str
    model_name: str
    """Calliope names a constraint with one snake_case word, which a Composer name need not
    be, so each is named by its place in the network's list."""
    terms: tuple[_CompiledTerm, ...]
    sense: str
    right_hand_side: float


def compile_constraints(network: NetworkModel) -> tuple[CompiledConstraint, ...]:
    """Raises ``SolveError`` (``INVALID``) for a constraint holding no decision variable on
    this network. A quantity matching nothing counts as 0."""
    return tuple(
        _compile(network, index, constraint) for index, constraint in enumerate(network.constraints)
    )


def _compile(network: NetworkModel, index: int, constraint: CustomConstraint) -> CompiledConstraint:
    resolved = resolve_linear_constraint(constraint.expression)
    if resolved is None:
        raise SolveError(
            FailureReason.INVALID,
            detail=f"Custom constraint `{constraint.name}` does not resolve on Calliope.",
        )
    terms = [
        compiled
        for term in resolved.terms
        if (compiled := _compile_term(network, term)) is not None
    ]
    if not terms:
        raise SolveError(
            FailureReason.INVALID,
            detail=(
                f"Custom constraint `{constraint.name}` holds no decision variable: every "
                "quantity in it matches nothing, so it cannot constrain the solve."
            ),
        )
    return CompiledConstraint(
        constraint.name,
        f"composer_{index}",
        tuple(terms),
        resolved.sense.value,
        resolved.constant,
    )


def _compile_term(network: NetworkModel, term: ResolvedTerm) -> _CompiledTerm | None:
    definition = term.definition
    matches = select_matches(term.quantity, list_variable_entries(network, definition))
    if not matches:
        return None
    filtered = dict.fromkeys(wanted.key for wanted in term.quantity.filters)
    slices = tuple(
        (
            dimension,
            tuple(sorted({label for entry in matches if (label := entry.find_label(dimension))})),
        )
        for dimension in definition.dimensions
        if dimension in filtered
    )
    return _CompiledTerm(
        term.coefficient,
        definition.name,
        definition.kind is QuantityKind.DISPATCH,
        slices,
    )


def build_constraint_math(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    return {
        "constraints": {
            constraint.model_name: _build_constraint_entry(constraint) for constraint in compiled
        }
    }


def _build_constraint_entry(constraint: CompiledConstraint) -> dict[str, Any]:
    slices: dict[str, list[dict[str, str]]] = {}
    sums: list[str] = []
    for position, term in enumerate(constraint.terms):
        selection = []
        for dimension, labels in term.slices:
            slice_name = f"term_{position}_{dimension}"
            slices[slice_name] = [{"expression": f"[{', '.join(labels)}]"}]
            selection.append(f"{dimension}=${slice_name}")
        sums.append(_build_sum(term, selection))
    entry: dict[str, Any] = {
        "description": f"The custom constraint `{constraint.name}`.",
        "equations": [
            {
                "expression": f"{''.join(sums).removeprefix(' + ').lstrip()} "
                f"{constraint.sense} {constraint.right_hand_side!r}"
            }
        ],
    }
    if slices:
        entry["slices"] = slices
    return entry


def _build_sum(term: _CompiledTerm, selection: list[str]) -> str:
    variable = f"{term.variable}[{', '.join(selection)}]" if selection else term.variable
    over = ["nodes", "techs", "carriers"]
    if term.weighted:
        variable = f"{variable} * {_WEIGHTS}"
        over.append(TIMESTEPS)
    sign = " - " if term.coefficient < 0 else " + "
    return f"{sign}{abs(term.coefficient)!r} * sum({variable}, over=[{', '.join(over)}])"


def build_constraint_metadata(
    model: calliope.model.Model, compiled: Sequence[CompiledConstraint]
) -> dict[str, float | bool]:
    """A MILP has no dual: HiGHS marks its duals invalid and Calliope then answers NaN."""
    metadata: dict[str, float | bool] = {}
    for constraint in compiled:
        metadata[build_constraint_binding_key(constraint.name)] = _is_binding(model, constraint)
        dual = float(model.backend.shadow_prices.get(constraint.model_name).item())
        if not math.isnan(dual):
            metadata[build_constraint_dual_key(constraint.name)] = dual
    return metadata


def _is_binding(model: calliope.model.Model, constraint: CompiledConstraint) -> bool:
    if constraint.sense == "==":
        return True
    activity = sum(_calculate_activity(model, term) for term in constraint.terms)
    slack = abs(activity - constraint.right_hand_side)
    return slack <= _BINDING_TOLERANCE * max(1.0, abs(constraint.right_hand_side))


def _calculate_activity(model: calliope.model.Model, term: _CompiledTerm) -> float:
    solved = model.backend.get_variable(term.variable, as_backend_objs=False)
    selected = solved.sel(_as_selection(term.slices))
    if term.weighted:
        selected = selected * model.inputs[_WEIGHTS]
    return term.coefficient * float(selected.astype(float).sum(skipna=True))


def _as_selection(slices: Sequence[tuple[str, Sequence[str]]]) -> Mapping[str, list[str]]:
    return {dimension: list(labels) for dimension, labels in slices}
