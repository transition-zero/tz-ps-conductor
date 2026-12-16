"""A custom constraint's expression as Calliope maths, over cells of node × tech × carrier ×
timestep aligned by their labels (decision 20 of the expressions design).

A carrier is part of a cell's component: ``over=components`` and a name written alone
collapse it with the node and tech, and two sides align on it where both have it, a side
without it broadcast across the other's carriers.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from typing import Final

from tz_ps_calliope.constraints import (
    CELL_DIMENSIONS,
    TIMESTEPS,
    ConstraintLookup,
    QuantityKind,
    find_held_definition,
)
from tz_ps_expressions import (
    COMPONENTS,
    TIME,
    Call,
    Expression,
    Negation,
    Number,
    Operation,
    Operator,
    build_window_text,
    is_one_name,
)
from tz_ps_models.expressions import (
    Quantity,
)

from tz_ps_files_calliope.constraint_refusals import (
    UnresolvedConstraintsError,
    build_refusal_error,
)

_WEIGHTS: Final = "timestep_weights"
_HOURS: Final = f"sum({_WEIGHTS}, over={TIMESTEPS})"

Labels = tuple[str, ...]
ErrorBuilder = Callable[[str], UnresolvedConstraintsError]


@dataclass(frozen=True)
class CompiledSide:
    text: str
    """The maths, or the number written as one where ``constant`` holds it."""
    dimensions: tuple[str, ...] = ()
    """The cell dimensions it keeps, timesteps aside, in ``CELL_DIMENSIONS`` order."""
    cells: frozenset[Labels] | None = None
    """The labels of each cell it holds on ``dimensions``; None where it has none."""
    has_time: bool = False
    has_variable: bool = False
    constant: float | None = None
    """Its value, where it is a number."""


@dataclass
class MathsBuilder:
    """Raises ``UnresolvedConstraintsError`` naming the constraint where its maths cannot
    be built: a division by zero, or a form the check refuses."""

    lookup: ConstraintLookup
    model_name: str
    constraint_name: str
    lookups: dict[str, tuple[tuple[str, ...], tuple[Labels, ...]]] = field(default_factory=dict)

    def build_error(self, problem: str) -> UnresolvedConstraintsError:
        return build_refusal_error(self.constraint_name, problem)

    def build(self, node: Expression) -> CompiledSide:
        match node:
            case Number(value=value):
                return _build_number(value)
            case Negation(operand=operand):
                return self._build_negation(self.build(operand))
            case Operation():
                return self._build_operation(node)
            case Call():
                return self._build_call(node)
            case Quantity():
                return self._build_quantity(node)
        raise self.build_error("does not resolve on Calliope")

    def _build_negation(self, operand: CompiledSide) -> CompiledSide:
        if operand.constant is not None:
            return _build_number(-operand.constant)
        return replace(operand, text=f"(-1 * {operand.text})")

    def _build_operation(self, node: Operation) -> CompiledSide:
        left, right = build_aligned(self.build(node.left), self.build(node.right), self.build_error)
        if left.constant is not None and right.constant is not None:
            return _build_number(self._calculate(node.operator, left.constant, right.constant))
        if node.operator is Operator.DIVIDE and right.constant == 0:
            raise self.build_error("divides by zero")
        return CompiledSide(
            f"({left.text} {node.operator.value} {right.text})",
            left.dimensions,
            left.cells,
            left.has_time or right.has_time,
            left.has_variable or right.has_variable,
        )

    def _calculate(self, operator: Operator, left: float, right: float) -> float:
        match operator:
            case Operator.ADD:
                return left + right
            case Operator.SUBTRACT:
                return left - right
            case Operator.MULTIPLY:
                return left * right
        if right == 0:
            raise self.build_error("divides by zero")
        return left / right

    def _build_call(self, node: Call) -> CompiledSide:
        if node.function == "total_timestep_weight":
            return CompiledSide(_HOURS)
        if node.window is not None:
            raise self.build_error(
                f"uses `over={build_window_text(node.window)}`, and Calliope cannot build a "
                "window yet"
            )
        if node.function not in ("sum", "mean") or len(node.arguments) != 1:
            raise self.build_error("does not resolve on Calliope")
        argument = self.build(node.arguments[0])
        if argument.constant is not None:
            return argument
        collapses_components = node.over in (None, COMPONENTS)
        collapses_time = node.over in (None, TIME) and argument.has_time
        over = [
            *(argument.dimensions if collapses_components else ()),
            *([TIMESTEPS] * collapses_time),
        ]
        limited = self._build_limited(argument)
        inner = f"{limited} * {_WEIGHTS}" if collapses_time else limited
        text = f"sum({inner}, over=[{', '.join(over)}])" if over else argument.text
        if node.function == "mean":
            text = self._build_mean(text, argument, collapses_components, collapses_time)
        if collapses_components:
            return CompiledSide(
                text,
                has_time=argument.has_time and not collapses_time,
                has_variable=argument.has_variable,
            )
        return replace(argument, text=text, has_time=argument.has_time and not collapses_time)

    def _build_limited(self, argument: CompiledSide) -> str:
        """Calliope's ``sum`` adds every cell either side of an aligned operation holds, and
        fails on a cell only one side holds, so a collapse reads only the shared cells."""
        if argument.cells is None:
            return argument.text
        name = f"{self.model_name}_cells_{len(self.lookups)}"
        self.lookups[name] = (argument.dimensions, tuple(sorted(argument.cells)))
        return f"where({argument.text}, {name})"

    def _build_mean(
        self, summed: str, argument: CompiledSide, collapses_components: bool, collapses_time: bool
    ) -> str:
        """Every cell a side holds holds a value at every timestep, so the count of what a
        mean collapses is the same for every cell it keeps."""
        divisors = []
        if collapses_components and argument.cells is not None:
            if not argument.cells:
                raise self.build_error("takes the mean of no value")
            divisors.append(repr(float(len(argument.cells))))
        if collapses_time:
            divisors.append(_HOURS)
        if not divisors:
            return summed
        return f"({summed} / ({' * '.join(divisors)}))"

    def _build_quantity(self, node: Quantity) -> CompiledSide:
        definition = find_held_definition(node.component_type, node.attribute)
        if definition is None:
            raise self.build_error("does not resolve on Calliope")
        entries = self.lookup.list_matched_entries(node)
        if not entries:
            return _build_number(0.0)
        name = f"{self.model_name}_term_{len(self.lookups)}"
        dimensions = definition.dimensions
        cells = frozenset(
            tuple(entry.find_label(dimension) or "" for dimension in dimensions)
            for entry in entries
        )
        self.lookups[name] = (dimensions, tuple(sorted(cells)))
        text = f"where({definition.name}, {name})"
        has_time = definition.kind is QuantityKind.DISPATCH
        if is_one_name(node.filters):
            return CompiledSide(
                f"sum({text}, over=[{', '.join(dimensions)}])",
                has_time=has_time,
                has_variable=True,
            )
        ordered = _build_ordered(dimensions)
        positions = [dimensions.index(dimension) for dimension in ordered]
        return CompiledSide(
            text,
            ordered,
            frozenset(tuple(labels[position] for position in positions) for labels in cells),
            has_time,
            has_variable=True,
        )


def build_aligned(
    left: CompiledSide, right: CompiledSide, build_error: ErrorBuilder
) -> tuple[CompiledSide, CompiledSide]:
    """Both kept to the cells both hold: two cells align where they agree on every
    dimension both have, and a dimension one side lacks is broadcast across the other's."""
    if left.cells is None or right.cells is None:
        cells = left.cells if right.cells is None else right.cells
        dimensions = left.dimensions or right.dimensions
        return replace(left, dimensions=dimensions, cells=cells), replace(
            right, dimensions=dimensions, cells=cells
        )
    dimensions = _build_ordered({*left.dimensions, *right.dimensions})
    cells = frozenset(_iterate_joined(left, right, dimensions))
    if not cells:
        raise build_error("aligns two sides that share no cell")
    return replace(left, dimensions=dimensions, cells=cells), replace(
        right, dimensions=dimensions, cells=cells
    )


def _iterate_joined(
    left: CompiledSide, right: CompiledSide, dimensions: tuple[str, ...]
) -> Iterable[Labels]:
    assert left.cells is not None and right.cells is not None
    shared = [dimension for dimension in left.dimensions if dimension in right.dimensions]
    by_shared: dict[Labels, list[dict[str, str]]] = {}
    for labels in right.cells:
        held = dict(zip(right.dimensions, labels, strict=True))
        by_shared.setdefault(tuple(held[dimension] for dimension in shared), []).append(held)
    for labels in left.cells:
        held = dict(zip(left.dimensions, labels, strict=True))
        for other in by_shared.get(tuple(held[dimension] for dimension in shared), []):
            joined = {**other, **held}
            yield tuple(joined[dimension] for dimension in dimensions)


def _build_ordered(dimensions: Iterable[str]) -> tuple[str, ...]:
    held = set(dimensions)
    return tuple(dimension for dimension in CELL_DIMENSIONS if dimension in held)


def _build_number(value: float) -> CompiledSide:
    return CompiledSide(repr(float(value)), constant=float(value))
