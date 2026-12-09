"""A network's custom constraints, compiled to a Calliope maths file applied after the
network's own, one row per aligned cell."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any, Final

from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.constraints import CELL_DIMENSIONS, TIMESTEPS, ConstraintLookup
from tz_ps_expressions import (
    list_form_problems,
    parse_constraint,
)
from tz_ps_models import (
    ConstraintSyntaxError,
    CustomConstraint,
    NetworkModel,
    ProblemSeverity,
)

from tz_ps_files_calliope._constraint_maths import CompiledSide, MathsBuilder, build_aligned
from tz_ps_files_calliope.constraint_refusals import (
    ConstraintRefusal,
    UnresolvedConstraintsError,
    build_refusal_error,
)

_DOES_NOT_RESOLVE: Final = "does not resolve on Calliope"
_NO_VARIABLE: Final = (
    "holds no decision variable: every quantity in it matches nothing, so it cannot "
    "constrain the solve"
)


@dataclass(frozen=True)
class CompiledConstraint:
    name: str
    model_name: str
    """Calliope names a constraint with one snake_case word, which a Conductor name need not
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


def build_compiled_constraints(network: NetworkModel) -> tuple[CompiledConstraint, ...]:
    """Raises ``UnresolvedConstraintsError`` with one refusal for each constraint the
    check refuses on this network, or that holds no decision variable on it, so a caller
    can report every one. A quantity matching nothing counts as 0."""
    lookup = ConstraintLookup(network)
    framework = CalliopeFramework()
    compiled: list[CompiledConstraint] = []
    refusals: list[ConstraintRefusal] = []
    for index, constraint in enumerate(network.constraints):
        try:
            compiled.append(_build_compiled_constraint(lookup, framework, index, constraint))
        except UnresolvedConstraintsError as refused:
            refusals.extend(refused.refusals)
    if refusals:
        raise UnresolvedConstraintsError(refusals)
    return tuple(compiled)


def _build_compiled_constraint(
    lookup: ConstraintLookup,
    framework: CalliopeFramework,
    index: int,
    constraint: CustomConstraint,
) -> CompiledConstraint:
    try:
        parsed = parse_constraint(constraint.expression)
    except ConstraintSyntaxError as refusal:
        raise build_refusal_error(constraint.name, _DOES_NOT_RESOLVE) from refusal
    errors = [
        problem.message
        for problem in list_form_problems(parsed, lookup, framework)
        if problem.severity is ProblemSeverity.ERROR
    ]
    if errors:
        raise build_refusal_error(constraint.name, f"{_DOES_NOT_RESOLVE}: {errors[0]}")
    model_name = f"conductor_{index}"
    builder = MathsBuilder(lookup, model_name, constraint.name)
    left, right = build_aligned(
        builder.build(parsed.left), builder.build(parsed.right), builder.build_error
    )
    if not (left.has_variable or right.has_variable):
        raise build_refusal_error(constraint.name, _NO_VARIABLE)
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
