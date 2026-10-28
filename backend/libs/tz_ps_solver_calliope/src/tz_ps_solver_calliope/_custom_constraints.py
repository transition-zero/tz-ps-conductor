"""A network's custom constraints, compiled to a Calliope maths file applied after the
network's own, and what the solve made of each."""

from __future__ import annotations

import math
from collections.abc import Sequence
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

_WEIGHTS: Final = "timestep_weights"
_PLACEMENT_DIMENSIONS: Final = ("techs", "nodes")

_BINDING_TOLERANCE: Final = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""


@dataclass(frozen=True)
class _CompiledTerm:
    coefficient: float
    variable: str
    weighted: bool
    lookup: str
    dimensions: tuple[str, ...]
    matches: tuple[tuple[str, ...], ...]
    """Each match's labels on ``dimensions``. They reach Calliope as data in the boolean
    ``lookup``, never in its maths, whose parser refuses a label that is not a plain word
    or that names a maths component."""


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
    model_name = f"composer_{index}"
    terms: list[_CompiledTerm] = []
    for term in resolved.terms:
        compiled = _compile_term(network, term, f"{model_name}_term_{len(terms)}")
        if compiled is not None:
            terms.append(compiled)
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
        model_name,
        tuple(terms),
        resolved.sense.value,
        resolved.constant,
    )


def _compile_term(network: NetworkModel, term: ResolvedTerm, lookup: str) -> _CompiledTerm | None:
    definition = term.definition
    entries = list_variable_entries(network, definition)
    matches = select_matches(term.quantity, entries)
    if not matches:
        return None
    filtered = dict.fromkeys(wanted.key for wanted in term.quantity.filters)
    if any(entry.component_type != term.quantity.component_type for entry in entries):
        # A tech and a node name one placement, and so the component type that holds it.
        filtered.update(dict.fromkeys(_PLACEMENT_DIMENSIONS))
    dimensions = tuple(dimension for dimension in definition.dimensions if dimension in filtered)
    labels = {
        tuple(entry.find_label(dimension) or "" for dimension in dimensions) for entry in matches
    }
    return _CompiledTerm(
        term.coefficient,
        definition.name,
        definition.kind is QuantityKind.DISPATCH,
        lookup,
        dimensions,
        tuple(sorted(labels)),
    )


def build_constraint_math(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    lookups = {
        term.lookup: {"dtype": "bool", "default": False} for term in _list_filtered(compiled)
    }
    constraints = {
        constraint.model_name: _build_constraint_entry(constraint) for constraint in compiled
    }
    return (
        {"lookups": lookups, "constraints": constraints}
        if lookups
        else {"constraints": constraints}
    )


def build_constraint_data(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    return {
        term.lookup: {
            "data": True,
            "dims": list(term.dimensions),
            "index": [list(labels) for labels in term.matches],
        }
        for term in _list_filtered(compiled)
    }


def _list_filtered(compiled: Sequence[CompiledConstraint]) -> list[_CompiledTerm]:
    return [term for constraint in compiled for term in constraint.terms if term.dimensions]


def _build_constraint_entry(constraint: CompiledConstraint) -> dict[str, Any]:
    sums = "".join(_build_sum(term) for term in constraint.terms)
    return {
        "description": f"The custom constraint `{constraint.name}`.",
        "equations": [
            {
                "expression": f"{sums.removeprefix(' + ').lstrip()} "
                f"{constraint.sense} {constraint.right_hand_side!r}"
            }
        ],
    }


def _build_sum(term: _CompiledTerm) -> str:
    variable = f"where({term.variable}, {term.lookup})" if term.dimensions else term.variable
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
    selected = model.backend.get_variable(term.variable, as_backend_objs=False)
    if term.dimensions:
        selected = selected.where(model.inputs[term.lookup].fillna(False).astype(bool))
    if term.weighted:
        selected = selected * model.inputs[_WEIGHTS]
    return term.coefficient * float(selected.astype(float).sum(skipna=True))
