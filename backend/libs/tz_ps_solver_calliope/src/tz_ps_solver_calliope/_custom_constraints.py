"""A network's custom constraints, compiled to a Calliope maths file applied after the
network's own, one row per aligned cell, and what the solve made of each."""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final

from tz_ps_calliope.constraints import (
    CELL_DIMENSIONS,
    TIMESTEPS,
    ConstraintLookup,
    list_form_problems,
)
from tz_ps_expressions import ConstraintSyntaxError, parse_constraint
from tz_ps_models import (
    CustomConstraint,
    FailureReason,
    NetworkModel,
    ProblemSeverity,
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
)
from tz_ps_ports import SolveError

from tz_ps_solver_calliope._constraint_maths import CompiledSide, MathsBuilder, build_aligned

if TYPE_CHECKING:
    import calliope.model
    import xarray as xr

_BINDING_TOLERANCE: Final = 1e-6
"""Relative to the right-hand side, and above HiGHS's default primal feasibility
tolerance of 1e-7, so a constraint the solver holds at its bound reads as binding."""

_NO_VARIABLE: Final = (
    "holds no decision variable: every quantity in it matches nothing, so it cannot "
    "constrain the solve"
)


@dataclass(frozen=True)
class CompiledConstraint:
    name: str
    model_name: str
    """Calliope names a constraint with one snake_case word, which a Composer name need not
    be, so each is named by its place in the network's list."""
    left: CompiledSide
    right: CompiledSide
    sense: str
    written_left: CompiledSide
    """The left side as written. ``left`` and ``right`` are normalised, so ``left`` differs
    from it wherever the right side holds a variable."""
    dimensions: tuple[str, ...]
    """The cell dimensions its rows are over, in ``CELL_DIMENSIONS`` order, timesteps aside."""
    cells: tuple[tuple[str, ...], ...] | None
    """Each row's labels on ``dimensions``, or None where it has no cell dimension."""
    has_time: bool
    lookups: dict[str, tuple[tuple[str, ...], tuple[tuple[str, ...], ...]]]
    """Each boolean lookup the maths reads, as its dimensions and the labels it holds. A
    label reaches Calliope as data, never in its maths, whose parser refuses a label that
    is not a plain word or that names a maths component."""

    @property
    def cells_lookup(self) -> str:
        return f"{self.model_name}_cells"

    @property
    def left_name(self) -> str:
        return f"{self.model_name}_left"

    @property
    def written_left_name(self) -> str:
        return f"{self.model_name}_written_left"

    @property
    def has_written_left_apart(self) -> bool:
        """Whether the written left side needs a global expression of its own: it is not a
        number, and the normalised left side is not it."""
        return self.written_left.constant is None and self.written_left != self.left

    @property
    def right_hand_side(self) -> float:
        assert self.right.constant is not None
        return self.right.constant

    @property
    def foreach(self) -> list[str]:
        return [*self.dimensions, *([TIMESTEPS] if self.has_time else [])]


def compile_constraints(network: NetworkModel) -> tuple[CompiledConstraint, ...]:
    """Raises ``SolveError`` (``INVALID``) for a constraint the check refuses on this
    network, or that holds no decision variable on it. A quantity matching nothing
    counts as 0."""
    lookup = ConstraintLookup(network)
    return tuple(
        _compile(network, lookup, index, constraint)
        for index, constraint in enumerate(network.constraints)
    )


def _compile(
    network: NetworkModel, lookup: ConstraintLookup, index: int, constraint: CustomConstraint
) -> CompiledConstraint:
    try:
        parsed = parse_constraint(constraint.expression)
    except ConstraintSyntaxError as refusal:
        raise _build_error(constraint.name, "does not resolve on Calliope") from refusal
    errors = [
        message
        for message, _, _, severity in list_form_problems(network, parsed)
        if severity is ProblemSeverity.ERROR
    ]
    if errors:
        raise _build_error(constraint.name, f"does not resolve on Calliope: {errors[0]}")
    model_name = f"composer_{index}"
    builder = MathsBuilder(lookup, model_name, constraint.name)
    left, right = build_aligned(
        builder.build(parsed.left), builder.build(parsed.right), builder.build_error
    )
    if not (left.has_variable or right.has_variable):
        raise _build_error(constraint.name, _NO_VARIABLE)
    written_left = left
    left, right = _build_normalised(left, right)
    dimensions = tuple(
        dimension
        for dimension in CELL_DIMENSIONS
        if dimension in left.dimensions or dimension in right.dimensions
    )
    cells = left.cells if left.cells is not None else right.cells
    return CompiledConstraint(
        constraint.name,
        model_name,
        left,
        right,
        parsed.sense.value,
        written_left,
        dimensions,
        None if cells is None else tuple(sorted(cells)),
        left.has_time or right.has_time,
        builder.lookups,
    )


def _build_normalised(left: CompiledSide, right: CompiledSide) -> tuple[CompiledSide, CompiledSide]:
    """Every variable on the left and a number alone on the right, so a dual's sign reads as
    the left side's, whichever side the constraint writes it on."""
    if right.constant is not None:
        return left, right
    if left.constant is not None:
        return replace(right, text=f"(-1 * {right.text})"), replace(
            left, text=repr(-left.constant), constant=-left.constant
        )
    zero = CompiledSide("0.0", left.dimensions, left.cells, constant=0.0)
    return replace(left, text=f"({left.text} - {right.text})"), zero


def _build_error(name: str, problem: str) -> SolveError:
    return SolveError(FailureReason.INVALID, detail=f"Custom constraint `{name}` {problem}.")


def build_constraint_math(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    """Each constraint, and its left side as a global expression, which the results then
    hold per cell, so whether a cell binds is read off the solve."""
    lookups = {
        name: {"dtype": "bool", "default": False}
        for constraint in compiled
        for name in _list_lookup_names(constraint)
    }
    constraints: dict[str, Any] = {}
    expressions: dict[str, Any] = {}
    for constraint in compiled:
        constraints[constraint.model_name] = _build_entry(
            constraint,
            f"The custom constraint `{constraint.name}`.",
            f"{constraint.left.text} {constraint.sense} {constraint.right.text}",
        )
        expressions[constraint.left_name] = _build_entry(
            constraint,
            f"The left side of the custom constraint `{constraint.name}`.",
            constraint.left.text,
        )
        if constraint.has_written_left_apart:
            expressions[constraint.written_left_name] = _build_entry(
                constraint,
                f"The left side of the custom constraint `{constraint.name}`, as written.",
                constraint.written_left.text,
            )
    math: dict[str, Any] = {"constraints": constraints, "global_expressions": expressions}
    if lookups:
        math = {"lookups": lookups, **math}
    return math


def _build_entry(constraint: CompiledConstraint, description: str, text: str) -> dict[str, Any]:
    entry: dict[str, Any] = {"description": description, "equations": [{"expression": text}]}
    if constraint.foreach:
        entry["foreach"] = constraint.foreach
    if constraint.cells is not None:
        entry["where"] = constraint.cells_lookup
    return entry


def _list_lookup_names(constraint: CompiledConstraint) -> list[str]:
    names = list(constraint.lookups)
    if constraint.cells is not None:
        names.append(constraint.cells_lookup)
    return names


def build_constraint_data(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    data: dict[str, Any] = {}
    for constraint in compiled:
        for name, (dimensions, labels) in constraint.lookups.items():
            data[name] = _build_lookup_data(dimensions, labels)
        if constraint.cells is not None:
            data[constraint.cells_lookup] = _build_lookup_data(
                constraint.dimensions, constraint.cells
            )
    return data


def _build_lookup_data(
    dimensions: tuple[str, ...], labels: tuple[tuple[str, ...], ...]
) -> dict[str, Any]:
    return {"data": True, "dims": list(dimensions), "index": [list(held) for held in labels]}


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
