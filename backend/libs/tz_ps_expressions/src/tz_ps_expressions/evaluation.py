"""A derived value worked out on numpy arrays of component × timestep, by the shape and
alignment rules a constraint's rows follow (decision 20 of the expressions design). A cell
holding no value is masked, and a sum or a mean leaves it out."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from typing import Protocol

import numpy as np
from tz_ps_models import Framework, Measure
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    ExpressionLookup,
    FloatGrid,
    HeldGrid,
    Quantity,
    Selection,
    Weighting,
)

from tz_ps_expressions import _functions
from tz_ps_expressions._built_ins import (
    CAPACITY_FACTOR,
    OPTIMAL_CAPACITY,
    REVENUE,
    SUPPLY,
    Formula,
    build_expansions,
    find_formula,
    locate_in_call,
)
from tz_ps_expressions._checks import (
    build_derived_shape,
    calculate_hours,
    is_declared,
    is_one_name,
)
from tz_ps_expressions._dimensions import COMPONENTS, TIME
from tz_ps_expressions._functions import list_functions
from tz_ps_expressions._tree import (
    Call,
    Comparator,
    Comparison,
    Condition,
    Expression,
    LogicalNot,
    LogicalOperation,
    LogicalOperator,
    Negation,
    Number,
    Operation,
    Operator,
)
from tz_ps_expressions.errors import DivisionByZeroError

_SOLVED_SUFFIX = "_opt"

_OBJECTIVE_WEIGHTING = "objective"
_PRICE = ("Bus", "marginal_price")
"""A bus's price, like money, is averaged over time by the objective weighting, and every
other value by the weighting that counts energy."""
_OPEX = "opex"
_ONCE_COSTS = (("start_up", "start_up_cost"), ("shut_down", "shut_down_cost"))
"""Each event and its cost. A start-up or a shut-down is charged once, however many hours
its snapshot stands for, so the solve stores that part of ``opex`` unweighted, and a mean
of ``opex`` divides it by the number of snapshots."""


@dataclass(frozen=True)
class _Taken:
    """The cells an enclosing ``where`` takes from the value being built. Only a taken cell
    can divide by zero."""

    cells: HeldGrid
    components: tuple[str, ...] | None
    component_types: tuple[str, ...]
    has_time: bool


class ValueSource(ExpressionLookup, Protocol):
    """What the calculation reads of one solved version."""

    @property
    def framework(self) -> Framework:
        """The framework the version names, which declares the measures and built-ins its
        expressions may call."""
        ...

    @property
    def objective(self) -> float | None:
        """The solve's whole objective, any constant the framework holds apart included;
        None where the version holds none."""
        ...

    @property
    def energy_weighting_name(self) -> str | None:
        """The snapshot weighting the framework counts energy by, or None where it names
        none."""
        ...

    def build_snapshot_weighting(self, name: str | None) -> FloatGrid:
        """The named snapshot weighting at each timestep, 1 at every timestep for None or
        a name the framework does not declare."""
        ...

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[FloatGrid, HeldGrid]:
        """A row per name, in order, with a column per timestep where ``is_over_time``, or
        one column. A None name, or a component holding no number there, is not held."""
        ...

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        """The component each of ``names`` names in ``attribute``, or None."""
        ...

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        """A row per component the selection admits, in ``list_matches`` order, or per
        component that holds the measure where there is no selection."""
        ...


def calculate_derived_value(
    expression: Expression,
    source: ValueSource,
    framework: Framework,
    *,
    allows_empty_alignment: bool = False,
) -> Cells:
    """Raises ``ConstraintCheckError`` where ``build_derived_shape`` refuses the expression
    on ``source``, so the cells always take the shape the check gives, and
    ``DivisionByZeroError`` where a held cell is divided by zero, unless it is in a cell
    that ``where`` leaves out."""
    build_derived_shape(
        expression, source, framework, allows_empty_alignment=allows_empty_alignment
    )
    return _Calculation(source, framework).build(expression)


def find_attribute_facts(reference: Quantity, source: ValueSource) -> AttributeFacts | None:
    """What the source knows of the attribute a quantity names, through the component its
    ``step`` names where it has one."""
    if reference.step is None:
        return source.find_attribute(reference.component_type, reference.attribute)
    stepped = source.find_attribute(reference.component_type, reference.step)
    if stepped is None or stepped.references is None:
        return None
    return source.find_attribute(stepped.references, reference.attribute)


@dataclass(frozen=True)
class FigureAnswer:
    cells: Cells
    held_cells: int
    """The held cells of the grid the outermost reduction consumed, or of ``cells`` where
    the expression reduces nothing. A reduction marks its answer held whatever it reduced,
    so counting ``cells`` alone cannot tell an empty sum from a true zero."""


def calculate_figure(
    expression: Expression, source: ValueSource, framework: Framework
) -> FigureAnswer:
    """As ``calculate_derived_value``, and the held cells beside the answer, in one pass."""
    build_derived_shape(expression, source, framework)
    calculation = _Calculation(source, framework)
    cells = calculation.build(expression)
    reduced = calculation.reduced_held_cells
    return FigureAnswer(cells, int(cells.is_held.sum()) if reduced is None else reduced)


class _Calculation:
    def __init__(self, source: ValueSource, framework: Framework) -> None:
        self._source = source
        self._framework = framework
        self._taken: _Taken | None = None
        self._is_in_mean = False
        self.reduced_held_cells: int | None = None
        """The held cells the last reduction consumed. Reductions finish inside out, so
        after the whole expression this holds the outermost one's."""

    @contextmanager
    def _set_taken(self, taken: _Taken | None) -> Iterator[None]:
        enclosing, self._taken = self._taken, taken
        try:
            yield
        finally:
            self._taken = enclosing

    @contextmanager
    def _set_in_mean(self, is_in_mean: bool) -> Iterator[None]:
        enclosing, self._is_in_mean = self._is_in_mean, is_in_mean
        try:
            yield
        finally:
            self._is_in_mean = enclosing

    def build(self, node: Expression) -> Cells:
        match node:
            case Number(value=value):
                return _build_scalar(value, is_held=True)
            case Negation(operand=operand):
                built = self.build(operand)
                once = None if built.once is None else -built.once
                return replace(_build_with_values(built, -built.values, built.is_held), once=once)
            case Operation():
                return self._build_operation(node)
            case Call():
                return self._build_call(node)
            case Quantity():
                return self._build_quantity(node)
            case Selection():
                raise AssertionError("the check refuses a selection outside a measure")
            case Comparison() | LogicalOperation() | LogicalNot():
                return self._build_condition(node)

    def _build_condition(self, node: Condition) -> Cells:
        """A cell is 1 where the condition holds and 0 where it does not, and a gap where any
        value it reads is a gap."""
        if isinstance(node, LogicalNot):
            built = self.build(node.operand)
            return _build_with_values(built, 1.0 - built.values, built.is_held)
        left, right = _build_aligned(self.build(node.left), self.build(node.right))
        if isinstance(node, LogicalOperation):
            combine = np.logical_and if node.operator is LogicalOperator.AND else np.logical_or
            holds = combine(left.values != 0, right.values != 0)
        else:
            holds = _COMPARISONS[node.comparator](left.values, right.values)
        condition = _build_from_operands(
            holds.astype(np.float64), left.is_held & right.is_held, left, right
        )
        return replace(
            condition,
            hours=0 if condition.has_time else None,
            weighting=_build_combined_weighting(left.weighting, right.weighting),
        )

    def _build_operation(self, node: Operation) -> Cells:
        left, right = _build_aligned(self.build(node.left), self.build(node.right))
        is_held = left.is_held & right.is_held
        match node.operator:
            case Operator.ADD:
                values = left.values + right.values
            case Operator.SUBTRACT:
                values = left.values - right.values
            case Operator.MULTIPLY:
                values = left.values * right.values
            case Operator.DIVIDE:
                is_zero = right.values == 0
                if self._is_any_taken(is_zero & is_held, left, right):
                    raise DivisionByZeroError(node.position, node.operator_end)
                values = np.divide(
                    left.values,
                    right.values,
                    out=np.zeros(np.broadcast_shapes(left.values.shape, right.values.shape)),
                    where=~is_zero,
                )
        hours = calculate_hours(node.operator, left.hours, right.hours)
        once = _build_combined_once(node.operator, left, right) if hours == 1 else None
        return replace(
            _build_from_operands(values, is_held, left, right),
            hours=hours,
            weighting=_build_combined_weighting(left.weighting, right.weighting),
            once=None if once is None else np.broadcast_to(once, values.shape),
        )

    def _is_any_taken(self, cells: HeldGrid, *operands: Cells) -> bool:
        if self._taken is None:
            return bool(cells.any())
        holder = next((operand for operand in operands if operand.components is not None), None)
        has_time = any(operand.has_time for operand in operands)
        if holder is None:
            projection = _build_projection(self._taken, None, (), has_time)
        else:
            projection = _build_projection(
                self._taken, holder.components, holder.component_types, has_time
            )
        return bool((cells & projection).any())

    def _build_call(self, node: Call) -> Cells:
        match node.function:
            case "total_timestep_weight":
                total = float(self._build_energy_weighting().sum())
                return _build_scalar(total, is_held=True)
            case _functions.OBJECTIVE:
                objective = self._source.objective
                return _build_scalar(objective or 0.0, is_held=objective is not None)
            case "where":
                return self._build_where(node.arguments)
        if is_declared(self._framework, node.function):
            return self._build_measure(node)
        taken = self._taken
        if taken is not None and node.function in list_functions("collapsing"):
            taken = _build_widened(taken, node.over)
        is_in_mean = self._is_in_mean or (node.function == "mean" and node.over != COMPONENTS)
        with self._set_taken(taken), self._set_in_mean(is_in_mean):
            argument = self.build(node.arguments[0])
        if isinstance(node.arguments[0], Condition) and node.function == "count":
            argument = _build_with_values(
                argument, argument.values, argument.is_held & (argument.values != 0)
            )
        if node.function == "abs":
            built = _build_with_values(argument, np.abs(argument.values), argument.is_held)
            if argument.once is None:
                return built
            return replace(built, once=np.sign(argument.values) * argument.once)
        return self._build_collapsed(node.function, argument, node.over)

    def _build_where(self, arguments: tuple[Expression, ...]) -> Cells:
        """With no third value, a cell the condition does not hold for is left out, so a
        ``sum`` or ``mean`` over it reads only the cells it holds for (decision 24). Each
        value is built taking only the cells the condition chooses it for."""
        condition = self.build(arguments[0])
        holds = condition.values != 0
        with self._set_taken(self._build_narrowed(condition, condition.is_held & holds)):
            chosen = self.build(arguments[1])
        if len(arguments) == 2:
            otherwise = _build_scalar(0.0, is_held=False)
        else:
            with self._set_taken(self._build_narrowed(condition, condition.is_held & ~holds)):
                otherwise = self.build(arguments[2])
        condition, chosen, otherwise = _build_all_aligned(condition, chosen, otherwise)
        holds = condition.values != 0
        values = np.where(holds, chosen.values, otherwise.values)
        is_held = condition.is_held & np.where(holds, chosen.is_held, otherwise.is_held)
        once = (
            None
            if chosen.once is None and otherwise.once is None
            else np.where(holds, _find_once(chosen), _find_once(otherwise))
        )
        hours = calculate_hours(Operator.ADD, chosen.hours, otherwise.hours)
        weighting = _build_combined_weighting(chosen.weighting, otherwise.weighting)
        return replace(
            _build_from_operands(values, is_held, condition, chosen, otherwise),
            hours=condition.hours if hours is None else hours,
            weighting=condition.weighting if weighting is None else weighting,
            once=None if once is None else np.broadcast_to(once, values.shape),
        )

    def _build_narrowed(self, condition: Cells, chosen: HeldGrid) -> _Taken:
        if self._taken is None:
            return _Taken(
                chosen, condition.components, condition.component_types, condition.has_time
            )
        named = condition if condition.components is not None else self._taken
        has_time = condition.has_time or self._taken.has_time
        enclosing = _build_projection(
            self._taken, named.components, named.component_types, has_time
        )
        return _Taken(chosen & enclosing, named.components, named.component_types, has_time)

    def _build_collapsed(self, function: str, cells: Cells, over: str | None) -> Cells:
        self.reduced_held_cells = int(cells.is_held.sum())
        axes = {COMPONENTS: (0,), TIME: (1,)}.get(over or "", (0, 1))
        keeps_time = cells.has_time and 1 not in axes
        ones = np.ones(cells.values.shape[1])
        weights = ones if keeps_time else cells.build_weights()
        scale = ones if keeps_time else cells.build_sum_scale()
        count = np.where(cells.is_held, weights, 0.0).sum(axis=axes, keepdims=True)
        once = None if cells.once is None else np.where(cells.is_held, cells.once, 0.0)
        summed_once = None if once is None else once.sum(axis=axes, keepdims=True)

        def build_sum() -> FloatGrid:
            assert scale is not None, "the check refuses a sum of neither a power nor an energy"
            return np.where(cells.is_held, cells.values * scale, 0.0).sum(axis=axes, keepdims=True)

        match function:
            case "sum":
                values = build_sum()
                is_held = np.ones_like(values, dtype=np.bool_)
            case "count":
                values, is_held = count, np.ones_like(count, dtype=np.bool_)
                summed_once = None
            case "mean":
                is_held = count > 0
                summed = build_sum()
                if summed_once is not None and not keeps_time:
                    steps = cells.is_held.sum(axis=axes, keepdims=True).astype(np.float64)
                    values = _calculate_held_ratio(summed - summed_once, count, is_held)
                    values = values + _calculate_held_ratio(summed_once, steps, is_held)
                else:
                    values = _calculate_held_ratio(summed, count, is_held)
                    if summed_once is not None:
                        summed_once = _calculate_held_ratio(summed_once, count, is_held)
            case _:
                values, is_held = _build_extreme(function, cells, axes)
                summed_once = None
        keeps_components = 0 not in axes
        return Cells(
            values,
            is_held,
            cells.components if keeps_components else None,
            cells.component_types if keeps_components else (),
            keeps_time,
            cells.hours if keeps_time else None,
            cells.weighting if keeps_time else None,
            summed_once if keeps_time else None,
        )

    def _build_quantity(self, node: Quantity) -> Cells:
        source = self._source
        names = source.list_matches(node)
        owner, targets = node.component_type, list[str | None](names)
        if node.step is not None:
            facts = source.find_attribute(owner, node.step)
            assert facts is not None and facts.references is not None
            targets = list(source.read_references(owner, node.step, names))
            owner = facts.references
        attribute = _find_solved_attribute(source, owner, node.attribute)
        facts = source.find_attribute(owner, attribute)
        assert facts is not None
        values, is_held = source.read_values(owner, attribute, targets, facts.is_over_time)
        weighting = (
            _OBJECTIVE_WEIGHTING
            if (owner, attribute) == _PRICE
            else self._source.energy_weighting_name
        )
        cells = Cells(
            values,
            is_held,
            tuple(names),
            (node.component_type,) * len(names),
            facts.is_over_time,
            0 if facts.is_over_time else None,
            self._build_weighting(weighting) if facts.is_over_time else None,
        )
        return _build_one_name(cells) if is_one_name(node.filters) else cells

    def _build_measure(self, node: Call) -> Cells:
        selection = node.arguments[0] if node.arguments else None
        assert selection is None or isinstance(selection, Selection)
        measure = self._framework.find_measure(node.function)
        if measure is None:
            formula = find_formula(self._framework, node.function)
            assert formula is not None, "the check passes no undeclared call"
            return self._build_built_in(formula, selection, node)
        cells = self._read_measure(measure.name, selection)
        if selection is not None and is_one_name(selection.filters):
            return _build_one_name(cells)
        return cells

    def _build_built_in(self, formula: Formula, selection: Selection | None, call: Call) -> Cells:
        cells = self._build_built_in_rows(formula, selection, call)
        if selection is not None and is_one_name(selection.filters):
            return _build_one_name(cells)
        return cells

    def _build_built_in_rows(
        self, formula: Formula, selection: Selection | None, call: Call
    ) -> Cells:
        if formula.is_generic:
            return self._build_generic(formula.name, selection)
        with locate_in_call(call):
            parts = [self.build(expansion) for expansion in build_expansions(formula, selection)]
        cells = parts[0] if len(parts) == 1 else _build_stacked(parts)
        if not formula.is_energy or not cells.has_time:
            return cells
        weighting = self._build_energy_weighting()
        energy = cells.values * weighting[np.newaxis, :]
        return self._build_energy(_build_with_values(cells, energy, cells.is_held))

    def _build_generic(self, name: str, selection: Selection | None) -> Cells:
        if name == CAPACITY_FACTOR:
            weight = float(self._build_energy_weighting().sum())
            capacity = self._read_measure(OPTIMAL_CAPACITY, selection)
            return _build_ratio(self._read_energy(SUPPLY, selection), capacity, weight)
        revenue = self._read_energy(REVENUE, selection)
        return _build_ratio(revenue, self._read_energy(SUPPLY, selection), 1.0)

    def _build_energy_weighting(self) -> FloatGrid:
        return self._source.build_snapshot_weighting(self._source.energy_weighting_name)

    def _read_measure(self, name: str, selection: Selection | None) -> Cells:
        measure = self._framework.find_measure(name)
        assert measure is not None
        cells = self._source.read_measure(measure, selection)
        if not cells.has_time:
            return cells
        energy = self._build_energy(cells, is_money=measure.is_money)
        if name != _OPEX or not self._is_in_mean:
            return energy
        return replace(energy, once=self._read_once_costs(cells))

    def _build_energy(self, cells: Cells, *, is_money: bool = False) -> Cells:
        """A measure over time is stored already multiplied by its snapshot weighting, so
        it is an energy, or money, in each timestep."""
        name = _OBJECTIVE_WEIGHTING if is_money else self._source.energy_weighting_name
        return replace(cells, hours=1, weighting=self._build_weighting(name))

    def _read_once_costs(self, cells: Cells) -> FloatGrid | None:
        """Each row's start-up and shut-down costs at each timestep, None where no row has
        any."""
        assert cells.components is not None
        source = self._source
        once = np.zeros(cells.values.shape)
        for component_type in dict.fromkeys(cells.component_types):
            rows = [row for row, kind in enumerate(cells.component_types) if kind == component_type]
            names = [cells.components[row] for row in rows]
            for event, cost in _ONCE_COSTS:
                if source.find_attribute(component_type, event) is None:
                    continue
                if source.find_attribute(component_type, cost) is None:
                    continue
                events, has_events = source.read_values(component_type, event, names, True)
                costs, has_costs = source.read_values(component_type, cost, names, True)
                with np.errstate(all="ignore"):
                    once[rows] += np.where(has_events & has_costs, events * costs, 0.0)
        return once if once.any() else None

    def _build_weighting(self, name: str | None) -> Weighting:
        return Weighting(name, self._source.build_snapshot_weighting(name))

    def _read_energy(self, name: str, selection: Selection | None) -> Cells:
        """The measure summed over time, a component holding none of it a gap."""
        cells = self._read_measure(name, selection)
        summed = self._build_collapsed("sum", cells, TIME)
        is_held = cells.is_held.any(axis=1, keepdims=True)
        return _build_with_values(summed, summed.values, is_held)


def _find_solved_attribute(source: ValueSource, component_type: str, attribute: str) -> str:
    """A variable's solved value is the result named ``<variable>_opt`` where the type
    declares one, as a capacity's is, and the variable itself otherwise."""
    facts = source.find_attribute(component_type, attribute)
    if facts is None or facts.kind is not AttributeKind.VARIABLE:
        return attribute
    solved = source.find_attribute(component_type, attribute + _SOLVED_SUFFIX)
    if solved is None or solved.kind is not AttributeKind.RESULT:
        return attribute
    return attribute + _SOLVED_SUFFIX


def _build_projection(
    taken: _Taken,
    components: tuple[str, ...] | None,
    component_types: tuple[str, ...],
    has_time: bool,
) -> HeldGrid:
    """``taken`` as a grid that broadcasts over cells of these dimensions. A cell feeding
    several taken cells is taken where any of them is, and a component ``taken`` does not
    name is not taken."""
    cells = taken.cells
    if taken.has_time and not has_time:
        cells = cells.any(axis=1, keepdims=True)
    if taken.components is None:
        return cells
    if components is None:
        return cells.any(axis=0, keepdims=True)
    taken_keys, keys = _list_row_keys(
        (taken.components, taken.component_types), (components, component_types)
    )
    rows = {key: row for row, key in enumerate(taken_keys)}
    padded = np.vstack([cells, np.zeros((1, cells.shape[1]), dtype=np.bool_)])
    return padded[[rows.get(key, len(cells)) for key in keys]]


def _build_widened(taken: _Taken, over: str | None) -> _Taken:
    """A collapse's argument is taken in every cell that it collapses into a taken cell."""
    axes = {COMPONENTS: (0,), TIME: (1,)}.get(over or "", (0, 1))
    components = None if 0 in axes else taken.components
    component_types = () if 0 in axes else taken.component_types
    has_time = taken.has_time and 1 not in axes
    projection = _build_projection(taken, components, component_types, has_time)
    return _Taken(projection, components, component_types, has_time)


def _build_aligned(left: Cells, right: Cells) -> tuple[Cells, Cells]:
    """Both kept to the components both hold, in the left side's order."""
    if left.components is None or right.components is None:
        return left, right
    left_keys, right_keys = _list_row_keys(
        (left.components, left.component_types), (right.components, right.component_types)
    )
    rows = {key: row for row, key in enumerate(right_keys)}
    kept = [row for row, key in enumerate(left_keys) if key in rows]
    return _build_rows(left, kept), _build_rows(right, [rows[left_keys[row]] for row in kept])


def _build_all_aligned(*operands: Cells) -> list[Cells]:
    """Each kept to the components every one holds, in the first one's order."""
    named = [operand for operand in operands if operand.components is not None]
    if not named:
        return list(operands)
    keys = _list_row_keys(*((operand.components, operand.component_types) for operand in named))
    shared = set(keys[0]).intersection(*keys[1:])
    order = [key for key in keys[0] if key in shared]
    rows = iter(keys)
    aligned = []
    for operand in operands:
        if operand.components is not None:
            index = {key: row for row, key in enumerate(next(rows))}
            operand = _build_rows(operand, [index[key] for key in order])
        aligned.append(operand)
    return aligned


def _list_row_keys(
    *named: tuple[tuple[str, ...] | None, tuple[str, ...]],
) -> list[list[tuple[str, str]]]:
    """Each row's type and name where one of them holds rows of several types, as a
    built-in over several types does, so a generator and a link of one name stay apart.
    The name alone otherwise, as the check pairs them, so ``Generator.p_nom_opt -
    Link.p_nom_opt`` pairs the generator and the link of one name."""
    is_typed = all(types for _, types in named) and any(len(set(types)) > 1 for _, types in named)
    return [
        list(zip(types if is_typed else ("",) * len(names or ()), names or (), strict=True))
        for names, types in named
    ]


def _build_rows(cells: Cells, rows: list[int]) -> Cells:
    assert cells.components is not None
    return replace(
        cells,
        values=cells.values[rows],
        is_held=cells.is_held[rows],
        once=None if cells.once is None else cells.once[rows],
        components=tuple(cells.components[row] for row in rows),
        component_types=(
            tuple(cells.component_types[row] for row in rows) if cells.component_types else ()
        ),
    )


def _build_stacked(parts: list[Cells]) -> Cells:
    """One built-in's rows of each type in turn, which share their dimensions."""
    first = parts[0]
    return replace(
        first,
        values=np.vstack([part.values for part in parts]),
        is_held=np.vstack([part.is_held for part in parts]),
        components=tuple(name for part in parts for name in part.components or ()),
        component_types=tuple(kind for part in parts for kind in part.component_types),
        once=None
        if all(part.once is None for part in parts)
        else np.vstack([_find_once(part) for part in parts]),
    )


def _build_one_name(cells: Cells) -> Cells:
    """A name written alone drops the component dimension; a name no component holds is
    a gap."""
    if len(cells.values) == 1:
        return replace(cells, components=None, component_types=())
    width = cells.values.shape[1]
    return replace(
        cells,
        values=np.zeros((1, width)),
        is_held=np.zeros((1, width), dtype=np.bool_),
        components=None,
        component_types=(),
        once=None,
    )


def _build_combined_weighting(left: Weighting | None, right: Weighting | None) -> Weighting | None:
    """A value that reads a bus's price keeps the price's weighting, as a measure of
    revenue does."""
    if left is None or (right is not None and right.name == _OBJECTIVE_WEIGHTING):
        return right
    return left


def _build_combined_once(operator: Operator, left: Cells, right: Cells) -> FloatGrid | None:
    """``once`` of an operation whose result counts hours once. It follows ``values``, so a
    sum keeps it and a product or a quotient scales it by the other side."""
    if left.once is None and right.once is None:
        return None
    match operator:
        case Operator.ADD:
            return _find_once(left) + _find_once(right)
        case Operator.SUBTRACT:
            return _find_once(left) - _find_once(right)
        case Operator.MULTIPLY if right.once is None:
            return _find_once(left) * right.values
        case Operator.MULTIPLY if left.once is None:
            return left.values * _find_once(right)
        case Operator.DIVIDE if right.once is None:
            is_zero = right.values == 0
            return np.divide(
                _find_once(left),
                right.values,
                out=np.zeros(np.broadcast_shapes(left.values.shape, right.values.shape)),
                where=~is_zero,
            )
    return None


def _find_once(cells: Cells) -> FloatGrid:
    return np.zeros(cells.values.shape) if cells.once is None else cells.once


def _calculate_held_ratio(dividend: FloatGrid, divisor: FloatGrid, is_held: HeldGrid) -> FloatGrid:
    return np.divide(dividend, divisor, out=np.zeros_like(dividend), where=is_held)


def _build_extreme(
    function: str, cells: Cells, axes: tuple[int, ...]
) -> tuple[FloatGrid, HeldGrid]:
    is_held = cells.is_held.any(axis=axes, keepdims=True)
    # `initial` keeps a selection that matches nothing from raising: a reduction over an
    # empty axis has no identity.
    if function == "min":
        held_only = np.where(cells.is_held, cells.values, np.inf)
        found = held_only.min(axis=axes, keepdims=True, initial=np.inf)
    else:
        held_only = np.where(cells.is_held, cells.values, -np.inf)
        found = held_only.max(axis=axes, keepdims=True, initial=-np.inf)
    return np.where(is_held, found, 0.0), is_held


def _build_ratio(dividend: Cells, divisor: Cells, scale: float) -> Cells:
    """Both read with one selection, so aligned by name; a zero divisor is a gap."""
    dividend, divisor = _build_aligned(dividend, divisor)
    scaled = divisor.values * scale
    is_zero = scaled == 0
    values = np.divide(
        dividend.values,
        scaled,
        out=np.zeros(dividend.values.shape),
        where=~is_zero,
    )
    return _build_with_values(dividend, values, dividend.is_held & divisor.is_held & ~is_zero)


_COMPARISONS = {
    Comparator.EQUAL: np.equal,
    Comparator.NOT_EQUAL: np.not_equal,
    Comparator.LESS: np.less,
    Comparator.LESS_EQUAL: np.less_equal,
    Comparator.GREATER: np.greater,
    Comparator.GREATER_EQUAL: np.greater_equal,
}


def _build_from_operands(values: FloatGrid, is_held: HeldGrid, *operands: Cells) -> Cells:
    """Cells worked out from aligned operands, named by the first that has components.
    ``values`` already has the shape the operands broadcast to."""
    holder = next((operand for operand in operands if operand.components is not None), operands[0])
    return Cells(
        values,
        np.broadcast_to(is_held, values.shape),
        holder.components,
        holder.component_types,
        any(operand.has_time for operand in operands),
    )


def _build_scalar(value: float, *, is_held: bool) -> Cells:
    return Cells(np.full((1, 1), value), np.full((1, 1), is_held), None)


def _build_with_values(cells: Cells, values: FloatGrid, is_held: HeldGrid) -> Cells:
    """``once`` belongs to the old values, so it goes."""
    return replace(cells, values=values, is_held=is_held, once=None)
