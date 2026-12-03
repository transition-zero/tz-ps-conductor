"""What ``Project.read_grouped_values`` reads of one version for a formula: its cells, the
key values of their rows, and the plain-measure path that leaves the grouping to storage."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from contextlib import AbstractContextManager, nullcontext
from dataclasses import replace
from typing import NamedTuple

import numpy as np
from tz_ps_datawarehouse import AggregateOutOfMemoryError, ExpressionAggregate
from tz_ps_expression_sql import (
    AggregatePlan,
    UnsupportedPart,
    build_aggregate_plan,
    build_grouped_plan,
)
from tz_ps_expressions import (
    COMPONENTS,
    Call,
    Comparison,
    Expression,
    LogicalNot,
    LogicalOperation,
    Negation,
    Operation,
    Shape,
    build_derived_shape,
    calculate_derived_value,
    find_declared,
    is_one_name,
    iterate_calls,
    iterate_references,
    list_built_in_expansions,
    list_derived_form_problems,
    parse_derived_value,
)
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    RESULTS_RUN_ID,
    TIME_KEY,
    Aggregate,
    ConstraintCheckError,
    ConstraintProblem,
    ConstraintSyntaxError,
    DivisionByZeroError,
    FilterCondition,
    FilterMatch,
    Framework,
    GroupedSeries,
    Measure,
    NetworkDocument,
    NetworkRecord,
    OverTime,
    ParameterType,
    ReducedTime,
    RunValuesQuery,
    TimeWindow,
    ValueFilter,
    ValueQuery,
    ValueType,
)
from tz_ps_models.expressions import (
    AttributeFacts,
    Cells,
    Filter,
    FilterOperator,
    FloatGrid,
    HeldGrid,
    ProblemSeverity,
    Quantity,
    Selection,
    Weighting,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.grouped_values import GroupedValues
from tz_ps_models.snapshot_weightings import OBJECTIVE_WEIGHTING

from tz_ps_conductor.derived_value_results import VersionValues
from tz_ps_conductor.errors import (
    ConductorError,
    InvalidFormulaError,
    InvalidValueQueryError,
    NetworkNotSolvedError,
    QueryTooLargeError,
)
from tz_ps_conductor.expression_checks import (
    find_attribute_facts,
    has_result_reference,
    is_result_function,
    list_expanded_parts,
)
from tz_ps_conductor.grouped_values import (
    Groups,
    PreCombined,
    build_grouped_values,
    validate_cell_count,
    validate_value_query,
)

_BUS_KEY = "bus"

_COUNT = "count"

_NAME_KEY = "name"

_NUMBERS = frozenset({ValueType.FLOAT, ValueType.INT})

_MEMBERSHIPS = frozenset({FilterOperator.IN, FilterOperator.NOT_IN})

_COMPARISONS = frozenset(
    {
        FilterOperator.EQUAL,
        FilterOperator.NOT_EQUAL,
        FilterOperator.LESS,
        FilterOperator.LESS_EQUAL,
        FilterOperator.GREATER,
        FilterOperator.GREATER_EQUAL,
    }
)

_IDENTITY_KEYS = (COMPONENT_KEY, COMPONENT_TYPE_KEY)

_INHERITING_FRAMEWORKS = frozenset({"calliope"})
"""Where a component's attribute can come from another component, as a Calliope TechNode
reads its Tech's, which storage does not."""


ReadAggregate = Callable[[AggregatePlan], ExpressionAggregate]


def read_grouped_values(
    stored: NetworkDocument,
    values: VersionValues,
    query: ValueQuery,
    evaluation_lock: AbstractContextManager[object],
    read_aggregate: ReadAggregate,
) -> GroupedValues:
    validate_value_query(query)
    record = stored.record
    framework = record.framework_name
    if not query.expression and query.filter is not None:
        kept = _read_kept_names(query.filter, values, framework)
        return _build_filter_count(query.filter.component_type, kept, values, query, record)
    expression, shape = _parse_checked(query.expression, values)
    if query.filter is not None:
        kept = _read_kept_names(query.filter, values, framework)
        expression = _build_filtered_expression(expression, query.filter.component_type, kept)
    is_solved = values.is_solved
    if not is_solved and _has_result_read(expression, values, framework):
        raise NetworkNotSolvedError(
            record.key.project,
            record.key.name,
            record.version.status.value,
            remedy=f"The formula {query.expression!r} reads a result, so solve the network first.",
        )
    if not is_solved:
        values = values.build_without_results()
    compiled = _find_aggregate_plan(expression, values, query)
    selection = _find_selection(expression)
    measure = (
        None
        if compiled is not None
        else _find_plain_measure(expression, query, selection, record, shape, values.framework)
    )
    grouped = (
        None
        if compiled is not None or measure is not None
        else _find_grouped_plan(expression, values, query, framework)
    )
    if measure is None and compiled is None and grouped is None:
        validate_cell_count(_calculate_cell_count(expression, values, record))
    # A read by time step builds a component × time grid wherever it is grouped.
    is_gridded = (
        compiled is None
        and grouped is None
        and (measure is None or _is_read_by_step(measure, query))
    )
    with evaluation_lock if is_gridded else nullcontext():
        try:
            if compiled is not None:
                groups, component_types, varies_over_time = _read_aggregate_groups(
                    compiled, query, read_aggregate
                )
            elif grouped is not None:
                groups, component_types, varies_over_time = _read_grouped_plan(
                    grouped, query, read_aggregate
                )
            elif measure is not None:
                groups, component_types = _read_measure_groups(
                    measure, selection, values, query, record
                )
                varies_over_time = measure.is_over_time
            else:
                groups, component_types, varies_over_time = _calculate_groups(
                    expression, values, query, framework
                )
        except AggregateOutOfMemoryError as refusal:
            raise _build_out_of_memory(refusal) from refusal
        except ConductorError as refusal:
            # Its traceback's frames hold the grid, which must go before the lock does.
            raise refusal.with_traceback(None)  # noqa: B904
    run_id = record.metadata.get(RESULTS_RUN_ID)
    is_count = query.aggregate is Aggregate.COUNT
    return GroupedValues(
        version_id=record.version.version_id,
        results_run_id=run_id
        if isinstance(run_id, str)
        and is_solved
        and has_result_reference(expression, values, values.framework)
        else None,
        expression=query.expression,
        unit=None if is_count else _find_unit(expression, values, framework),
        varies_over_time=varies_over_time,
        component_types=component_types,
        aggregate=query.aggregate,
        time=groups.time,
        keys=groups.keys,
        series=groups.series,
    )


def _build_out_of_memory(refusal: AggregateOutOfMemoryError) -> QueryTooLargeError:
    """One compiled formula asked DuckDB for more memory than this warehouse's cap allows.
    Storage is the one way a value query is answered, so the request fails here."""
    return QueryTooLargeError(
        "the formula needs more memory than one query may take; narrow it with a "
        f"selection or a filter ({refusal})"
    )


def _find_aggregate_plan(
    expression: Expression, values: VersionValues, query: ValueQuery
) -> AggregatePlan | None:
    """The plan that answers this request in storage, or None where the engine answers it.

    Only a request for one number takes this path: the formula states its own reduction,
    nothing is grouped, no window narrows the time axis and the query counts nothing. A
    formula that states no reduction takes ``_find_grouped_plan`` instead, which lets the
    query reduce it. A count reads the components the grid holds, which one number does
    not carry.
    """
    if query.group_by or query.time != TimeWindow() or query.aggregate is Aggregate.COUNT:
        return None
    plan = build_aggregate_plan(expression, values)
    if isinstance(plan, UnsupportedPart) or plan.reduction is None:
        return None
    return plan


def _read_aggregate_groups(
    plan: AggregatePlan, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """The one number storage worked out, grouped by the same code the engine's cells go
    through."""
    (answer,) = _read_aggregate(plan, read_aggregate).cells
    cells = Cells(
        np.full((1, 1), 0.0 if answer.value is None else answer.value),
        np.full((1, 1), answer.is_held),
        None,
    )
    return build_grouped_values(cells, {}, query), (), False


def _read_aggregate(plan: AggregatePlan, read_aggregate: ReadAggregate) -> ExpressionAggregate:
    """Storage raises a zero divisor as the engine does, so the refusal reaches the caller
    in the one form a transport maps."""
    try:
        return read_aggregate(plan)
    except DivisionByZeroError as refusal:
        raise _build_refusal(refusal) from refusal


class _GroupedRead(NamedTuple):
    """One plan storage answers a figure for each group with, the value of each key for
    each group, and the component types the answer covers."""

    plan: AggregatePlan
    key_values: dict[str, tuple[str | None, ...]]
    component_types: tuple[str, ...]


def _find_grouped_plan(
    expression: Expression, values: VersionValues, query: ValueQuery, framework: str
) -> _GroupedRead | None:
    """The plan that answers this request in storage as one figure for each group, or None
    where no plan answers the formula.

    The formula states no reduction of its own here: the query reduces it, over the
    components of each group and then over time. Storage adds the components of a group
    together and answers one row for each group and timestep, so the answer's own size
    bounds the read, and nothing grows with the network.

    Each row also carries how many cells it counts and the part of it below zero, so a
    caller that folds several rows into one group still answers the mean of their cells
    and the sign split of their values.
    """
    plan = build_aggregate_plan(expression, values)
    if isinstance(plan, UnsupportedPart) or plan.reduction is not None:
        return None
    keys = _list_keys(query)
    if not plan.has_components:
        return _build_shared_read(plan, query, keys)
    names = plan.components
    component_types = (plan.component_type,) * len(names)
    if not names:
        _validate_keys_of_references(expression, values, query, framework)
    rows = _build_key_rows(keys, names, component_types, values, framework)
    combinations = list(dict.fromkeys(rows))
    index = {combination: position for position, combination in enumerate(combinations)}
    return _GroupedRead(
        build_grouped_plan(
            plan,
            _build_grouped_aggregate(query),
            [index[row] for row in rows],
            len(combinations),
            is_split_by_sign=query.split_by_sign,
        ),
        {
            key: tuple(combination[position] for combination in combinations)
            for position, key in enumerate(keys)
        },
        tuple(sorted(set(component_types))),
    )


def _build_grouped_aggregate(query: ValueQuery) -> str:
    """What storage combines the components of one group with. A mean takes the sum and
    the cells it counted, because a caller that folds several groups into one divides by
    the cells and not by the groups."""
    if query.aggregate is Aggregate.MEAN:
        return Aggregate.SUM.value
    return query.aggregate.value


def _build_shared_read(plan: AggregatePlan, query: ValueQuery, keys: Sequence[str]) -> _GroupedRead:
    """A formula whose every reference names one component answers one value the whole
    network shares, so it is one group with no component axis. There is nothing to group
    by and nothing to count."""
    if query.aggregate is Aggregate.COUNT:
        raise InvalidValueQueryError("aggregate", "the formula has no components to count")
    if keys:
        raise InvalidValueQueryError("group_by", "the formula has no components to group")
    return _GroupedRead(
        build_grouped_plan(
            plan, _build_grouped_aggregate(query), (), 1, is_split_by_sign=query.split_by_sign
        ),
        {},
        (),
    )


def _build_key_rows(
    keys: Sequence[str],
    names: Sequence[str],
    component_types: Sequence[str],
    values: VersionValues,
    framework: str,
) -> list[tuple[str | None, ...]]:
    """Each component's value for every key, as one tuple, in the plan's own order. With no
    key every component is in one group, and with no component there is no group at all."""
    if not keys:
        return [()] * len(names)
    stand_in = Cells(
        np.zeros((len(names), 1)),
        np.zeros((len(names), 1), dtype=np.bool_),
        tuple(names),
        tuple(component_types),
    )
    columns = [_build_key_values(key, stand_in, values, framework) for key in keys]
    return list(zip(*columns, strict=True))


def _read_grouped_plan(
    found: _GroupedRead, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """The figures storage worked out for each group, reduced over time and narrowed by the
    query's limits here, where the answer's own size bounds the work."""
    plan = found.plan
    grouping = plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    if grouping.aggregate == _COUNT:
        return _read_counted_plan(found, query, read_aggregate)
    width = plan.timestep_count if plan.has_time else 1
    answered = _read_answered(found, read_aggregate, width)
    cells = Cells(
        answered.numbers,
        answered.is_held,
        None,
        (),
        plan.has_time,
        plan.hours if plan.has_time else None,
        Weighting(plan.weighting_name, np.asarray(plan.weighting, dtype=np.float64))
        if plan.has_time
        else None,
    )
    return (
        build_grouped_values(cells, found.key_values, query, answered.build_pre_combined(query)),
        found.component_types,
        cells.has_time,
    )


class _Answered(NamedTuple):
    """The grid of one number for each group and timestep that storage answered, with the
    cells behind each number and the part of it below zero."""

    numbers: FloatGrid
    is_held: HeldGrid
    counts: FloatGrid
    negative: FloatGrid

    def build_pre_combined(self, query: ValueQuery) -> PreCombined:
        return PreCombined(self.counts, self.negative if query.split_by_sign else None)


def _read_answered(found: _GroupedRead, read_aggregate: ReadAggregate, width: int) -> _Answered:
    plan = found.plan
    grouping = plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    shape = (grouping.count, width)
    answered = _Answered(
        np.zeros(shape), np.zeros(shape, dtype=np.bool_), np.zeros(shape), np.zeros(shape)
    )
    for cell in _read_aggregate(plan, read_aggregate).cells:
        assert cell.group is not None, "a grouped plan names the group of each number"
        at = cell.group, (0 if cell.timestep is None else cell.timestep)
        answered.numbers[at] = 0.0 if cell.value is None else cell.value
        answered.is_held[at] = cell.is_held
        answered.counts[at] = cell.cell_count
        answered.negative[at] = 0.0 if cell.negative is None else cell.negative
    return answered


def _read_counted_plan(
    found: _GroupedRead, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """How many components each group holds. Storage counts the components of each group
    that hold a cell, and the groups fold into the query's own by adding those counts up:
    a component holds one combination of the keys, so no component is counted twice.
    """
    answered = _read_answered(found, read_aggregate, 1)
    cells = Cells(answered.numbers, answered.is_held, None, ())
    groups = build_grouped_values(cells, found.key_values, replace(query, aggregate=Aggregate.SUM))
    types = found.component_types if answered.numbers.any() else ()
    if found.plan.components or found.key_values:
        return groups, types, False
    return groups._replace(series=(GroupedSeries((), (0.0,)),)), types, False


def _calculate_groups(
    expression: Expression, values: VersionValues, query: ValueQuery, framework: str
) -> tuple[Groups, tuple[str, ...], bool]:
    """The groups, the types and whether the formula varies over time. The grid goes when
    this returns, so a caller holding the evaluation lock holds one grid at most."""
    cells = _calculate_cells(expression, values, query.filter is not None)
    types = tuple(sorted(set(cells.component_types)))
    if query.aggregate is Aggregate.COUNT:
        if cells.components is None:
            raise InvalidValueQueryError("aggregate", "the formula has no components to count")
        held = cells.is_held.any(axis=1).tolist()
        names = tuple(name for name, is_held in zip(cells.components, held, strict=True) if is_held)
        if not names:
            _validate_keys_of_references(expression, values, query, framework)
        kinds = tuple(
            kind for kind, is_held in zip(cells.component_types, held, strict=True) if is_held
        )
        counted = _build_count_groups(names, kinds, values, query, framework)
        return counted, tuple(sorted(set(kinds))), False
    if cells.components == ():
        _validate_keys_of_references(expression, values, query, framework)
    keys = {key: _build_key_values(key, cells, values, framework) for key in _list_keys(query)}
    groups = build_grouped_values(cells, keys, query)
    return groups, types, cells.has_time


def _validate_keys_of_references(
    expression: Expression, values: VersionValues, query: ValueQuery, framework: str
) -> None:
    """An answer with no components reads no key, so nothing else checks one."""
    read = tuple(
        dict.fromkeys(
            found.component_type
            for found in iterate_references(expression)
            if not is_one_name(found.filters)
        )
    )
    for key in _list_keys(query):
        _validate_key(key, read, values, framework)


def _build_filter_count(
    component_type: str,
    names: frozenset[str],
    values: VersionValues,
    query: ValueQuery,
    record: NetworkRecord,
) -> GroupedValues:
    """Reads only the keys and builds no grid."""
    for key in _list_keys(query):
        _validate_key(key, (component_type,), values, record.framework_name)
    matched = tuple(sorted(names))
    groups = _build_count_groups(
        matched, (component_type,) * len(matched), values, query, record.framework_name
    )
    return GroupedValues(
        version_id=record.version.version_id,
        results_run_id=None,
        expression="",
        unit=None,
        varies_over_time=False,
        component_types=(component_type,) if matched else (),
        aggregate=query.aggregate,
        time=None,
        keys=groups.keys,
        series=groups.series,
    )


def _build_count_groups(
    names: tuple[str, ...],
    component_types: tuple[str, ...],
    values: VersionValues,
    query: ValueQuery,
    framework: str,
) -> Groups:
    rows = len(names)
    ones = Cells(np.ones((rows, 1)), np.ones((rows, 1), dtype=np.bool_), names, component_types)
    keys = {key: _build_key_values(key, ones, values, framework) for key in _list_keys(query)}
    groups = build_grouped_values(ones, keys, replace(query, aggregate=Aggregate.SUM))
    if rows or keys:
        return groups
    return groups._replace(series=(GroupedSeries((), (0.0,)),))


def _read_kept_names(
    value_filter: ValueFilter, values: VersionValues, framework: str
) -> frozenset[str]:
    component_type = value_filter.component_type
    if get_framework_or_fallback(framework).find_component_type(component_type) is None:
        raise InvalidValueQueryError(
            "filter.component_type", f"the network has no component type {component_type!r}"
        )
    matched = [
        _read_condition_matches(
            component_type, condition, f"filter.conditions.{index}", values, framework
        )
        for index, condition in enumerate(value_filter.conditions)
    ]
    if not matched:
        return frozenset(values.list_matches(Selection(component_type, (), 0, end=0)))
    if value_filter.match is FilterMatch.ALL:
        return frozenset[str].intersection(*matched)
    return frozenset[str]().union(*matched)


def _read_condition_matches(
    component_type: str,
    condition: FilterCondition,
    field: str,
    values: VersionValues,
    framework: str,
) -> frozenset[str]:
    found = _find_key(component_type, condition.key, values, framework)
    parameter = None if found is None else found.parameter
    if (
        found is None
        or found.facts.is_over_time
        or (parameter is not None and parameter.is_output_field)
    ):
        raise InvalidValueQueryError(
            f"{field}.key",
            f"{component_type} components hold no {condition.key!r} as one input value; a key "
            "is an attribute or one step through a reference",
        )
    is_number = parameter is not None and parameter.value_type in _NUMBERS
    if condition.operator not in (_COMPARISONS if is_number else _MEMBERSHIPS):
        raise InvalidValueQueryError(
            f"{field}.operator",
            "a number key takes a comparison, and a text or yes/no key 'in' or 'not in'",
        )
    if is_number and not _is_one_number(condition.values):
        raise InvalidValueQueryError(f"{field}.values", "a comparison takes exactly one number")

    def read_matches(operator: FilterOperator, wanted: tuple[str, ...]) -> frozenset[str]:
        held = Filter(found.attribute, wanted, 0, operator, found.step, end=0)
        return frozenset(values.list_matches(Selection(component_type, (held,), 0, end=0)))

    named = tuple(value for value in condition.values if value is not None)
    matched = read_matches(condition.operator, named)
    if condition.operator is FilterOperator.NOT_EQUAL:
        # The selection keeps a component that holds no value as unequal.
        matched &= read_matches(FilterOperator.GREATER_EQUAL, ("-inf",))
    if None in condition.values:
        # `like "*"` keeps every component that holds a value, of any kind.
        unheld = read_matches(FilterOperator.NOT_IN, ()) - read_matches(FilterOperator.LIKE, ("*",))
        matched = matched | unheld if condition.operator is FilterOperator.IN else matched - unheld
    return matched


def _is_one_number(held: Sequence[str | None]) -> bool:
    if len(held) != 1 or held[0] is None:
        return False
    try:
        return math.isfinite(float(held[0]))
    except ValueError:
        return False


class _Key(NamedTuple):
    owner: str
    attribute: str
    step: str | None
    facts: AttributeFacts
    parameter: ParameterType | None


def _find_key(component_type: str, key: str, values: VersionValues, framework: str) -> _Key | None:
    attribute, dot, step = key.partition(".")
    facts = values.find_attribute(component_type, attribute)
    if not dot:
        if facts is None:
            return None
        parameter = _find_parameter(component_type, attribute, framework)
        return _Key(component_type, attribute, None, facts, parameter)
    owner = None if facts is None else facts.references
    stepped = None if owner is None else values.find_attribute(owner, step)
    if owner is None or stepped is None:
        return None
    return _Key(owner, attribute, step, stepped, _find_parameter(owner, step, framework))


def _build_filtered_expression(
    expression: Expression, component_type: str, names: frozenset[str]
) -> Expression:
    """Keeps ``names`` beside any selection a reference holds."""
    if not any(
        reference.component_type == component_type for reference in iterate_references(expression)
    ):
        raise InvalidValueQueryError(
            "filter.component_type", f"the formula reads no {component_type}"
        )
    kept = Filter(_NAME_KEY, tuple(sorted(names)), 0, FilterOperator.IN, end=0)
    return _build_with_filter(expression, component_type, kept)


def _build_with_filter(node: Expression, component_type: str, kept: Filter) -> Expression:
    match node:
        case Quantity() | Selection() if node.component_type == component_type:
            # A reference to one named component stays a single value, so it still
            # broadcasts across the components the filter keeps.
            if is_one_name(node.filters):
                return node
            return replace(node, filters=(*node.filters, kept))
        case Negation() | LogicalNot():
            return replace(node, operand=_build_with_filter(node.operand, component_type, kept))
        case Operation() | Comparison() | LogicalOperation():
            return replace(
                node,
                left=_build_with_filter(node.left, component_type, kept),
                right=_build_with_filter(node.right, component_type, kept),
            )
        case Call():
            return replace(
                node,
                arguments=tuple(
                    _build_with_filter(argument, component_type, kept)
                    for argument in node.arguments
                ),
            )
    return node


def _parse_checked(text: str, values: VersionValues) -> tuple[Expression, Shape]:
    """Refuses what saving the formula as a derived value refuses."""
    try:
        expression = parse_derived_value(text)
        problems = list_derived_form_problems(expression, values.lookup, values.framework)
        error = next((held for held in problems if held.severity is ProblemSeverity.ERROR), None)
        if error is not None:
            raise ConstraintCheckError(error.message, error.position, error.end)
        return expression, build_derived_shape(expression, values, values.framework)
    except (ConstraintSyntaxError, ConstraintCheckError) as refusal:
        raise _build_refusal(refusal) from refusal


def _has_result_read(expression: Expression, values: VersionValues, framework: str) -> bool:
    """Whether only a solve gives what the formula reads: a measure, or an attribute the
    solve writes. A capacity is a variable with an input, so it reads that input."""
    parts = list_expanded_parts(expression, values.framework)
    calls = (call for part in parts for call in iterate_calls(part))
    if any(is_result_function(call.function, values.framework) for call in calls):
        return True
    for reference in (held for part in parts for held in iterate_references(part)):
        if not isinstance(reference, Quantity):
            continue
        parameter = _find_parameter(_find_owner(reference, values), reference.attribute, framework)
        if parameter is not None and parameter.is_output_field:
            return True
    return False


def _find_owner(quantity: Quantity, values: VersionValues) -> str:
    """The component type whose attribute the quantity reads, past its step."""
    if quantity.step is None:
        return quantity.component_type
    stepped = values.find_attribute(quantity.component_type, quantity.step)
    if stepped is None or stepped.references is None:
        return quantity.component_type
    return stepped.references


def _find_parameter(component_type: str, attribute: str, framework: str) -> ParameterType | None:
    declared = get_framework_or_fallback(framework).find_component_type(component_type)
    return None if declared is None else declared.find_parameter_type(attribute)


def _calculate_cells(expression: Expression, values: VersionValues, is_filtered: bool) -> Cells:
    """A filter can leave two sides of the formula no component in common, which answers
    no row rather than refusing the formula the check already passed."""
    try:
        return calculate_derived_value(
            expression, values, values.framework, allows_empty_alignment=is_filtered
        )
    except DivisionByZeroError as refusal:
        raise _build_refusal(refusal) from refusal


def _build_refusal(
    refusal: ConstraintSyntaxError | ConstraintCheckError | DivisionByZeroError,
) -> InvalidFormulaError:
    return InvalidFormulaError(
        (ConstraintProblem(0, "expression", refusal.message, refusal.position, refusal.end),)
    )


def _list_keys(query: ValueQuery) -> list[str]:
    return [key for key in query.group_by if key != TIME_KEY]


def _find_plain_measure(
    expression: Expression,
    query: ValueQuery,
    selection: Selection | None,
    record: NetworkRecord,
    shape: Shape,
    framework: Framework,
) -> Measure | None:
    """The measure a formula of one measure call reads, which storage groups, unless storage
    would answer otherwise than the engine, or would make a Python float of every value.
    Storage sums a group's rows before a sign split, reads a branch's ``bus`` at each port,
    reads a yes/no attribute as null, and keeps a component one name selects."""
    if (
        query.aggregate is not Aggregate.SUM
        or query.split_by_sign
        or _BUS_KEY in query.group_by
        or any("." in key for key in query.group_by)
    ):
        return None
    measure = _find_measure_call(expression, framework)
    if measure is None or not measure.is_per_component or not shape.has_components:
        return None
    if _is_read_by_step(measure, query) and COMPONENT_KEY in query.group_by:
        return None
    attribute_keys = [key for key in _list_keys(query) if key not in _IDENTITY_KEYS]
    if attribute_keys and record.framework_name.strip().lower() in _INHERITING_FRAMEWORKS:
        return None
    types = (
        _list_component_types(measure, record) if selection is None else (selection.component_type,)
    )
    if any(_is_yes_no(key, types, record.framework_name) for key in _list_keys(query)):
        return None
    return measure


def _is_read_by_step(measure: Measure, query: ValueQuery) -> bool:
    return measure.is_over_time and (
        TIME_KEY in query.group_by or query.time != TimeWindow() or query.over_time is OverTime.MEAN
    )


def _is_yes_no(key: str, component_types: Sequence[str], framework: str) -> bool:
    return any(
        (parameter := _find_parameter(component_type, key, framework)) is not None
        and parameter.value_type is ValueType.BOOL
        for component_type in component_types
    )


def _list_component_types(measure: Measure, record: NetworkRecord) -> list[str]:
    """The types the network holds that a measure covers, as the record spells them."""
    covered = (
        None
        if measure.component_types is None
        else {component_type.lower() for component_type in measure.component_types}
    )
    return [
        component_type
        for component_type in record.component_counts
        if covered is None or component_type.lower() in covered
    ]


def _calculate_component_count(measure: Measure, record: NetworkRecord) -> int:
    return sum(
        record.component_counts[component_type]
        for component_type in _list_component_types(measure, record)
    )


def _find_measure_call(
    expression: Expression, framework: Framework, *, with_built_ins: bool = False
) -> Measure | None:
    if not isinstance(expression, Call) or expression.over is not None:
        return None
    declared = find_declared(framework, expression.function)
    if declared is None:
        return None
    measure = declared if with_built_ins else framework.find_measure(expression.function)
    if measure is None:
        return None
    arguments = expression.arguments
    if arguments and (len(arguments) > 1 or not isinstance(arguments[0], Selection)):
        return None
    return measure


def _find_selection(expression: Expression) -> Selection | None:
    if not isinstance(expression, Call):
        return None
    argument = next(iter(expression.arguments), None)
    return argument if isinstance(argument, Selection) else None


def _read_measure_groups(
    measure: Measure,
    selection: Selection | None,
    values: VersionValues,
    query: ValueQuery,
    record: NetworkRecord,
) -> tuple[Groups, tuple[str, ...]]:
    keys = _list_keys(query)
    timestep_count = len(record.timesteps)
    filters: dict[str, frozenset[str]] = {}
    if selection is None:
        matched = _calculate_component_count(measure, record)
    else:
        names = values.list_matches(selection)
        matched = len(names)
        filters = {
            COMPONENT_TYPE_KEY: frozenset({selection.component_type}),
            COMPONENT_KEY: frozenset(names),
        }
    by_step = _is_read_by_step(measure, query)
    if by_step:
        validate_cell_count(matched * timestep_count)
    # By type first, so the keys can be checked against the types that hold the measure.
    table = values.read_run_values(
        RunValuesQuery(
            names=frozenset({measure.name}),
            filters=filters,
            group_by=(COMPONENT_TYPE_KEY, *keys),
            is_over_time=by_step,
        )
    )
    rows = table.groups
    if selection is None:
        types = tuple(sorted({str(row.group[0]) for row in rows}))
    else:
        types = (selection.component_type,) if names else ()
    for key in keys:
        _validate_key(key, types, values, record.framework_name)
    if by_step:
        grid = np.asarray(
            [[np.nan if value is None else value for value in row.values or ()] for row in rows],
            dtype=np.float64,
        ).reshape(len(rows), timestep_count)
    else:
        grid = np.asarray([[row.total] for row in rows], dtype=np.float64).reshape(len(rows), 1)
    key_values = {
        key: [
            _read_key_or_default(row.group[column], str(row.group[0]), key, record.framework_name)
            for row in rows
        ]
        for column, key in enumerate(keys, start=1)
    }
    if selection is not None:
        # The engine answers a selected component that holds no row, as a group with no value.
        held = _list_selected_key_values(keys, selection, names, values)
        grid = np.vstack([grid, np.full((len(held), grid.shape[1]), np.nan)])
        for column, key in enumerate(keys):
            key_values[key].extend(combination[column] for combination in held)
    weighting = OBJECTIVE_WEIGHTING if measure.is_money else values.energy_weighting_name
    cells = Cells(
        grid,
        ~np.isnan(grid),
        None,
        has_time=by_step,
        hours=1 if by_step else None,
        weighting=Weighting(weighting, values.build_snapshot_weighting(weighting))
        if by_step
        else None,
    )
    groups = build_grouped_values(cells, key_values, query)
    if measure.is_over_time and not by_step:
        groups = groups._replace(time=ReducedTime(0, timestep_count, OverTime.SUM, None))
    return groups, types


def _list_selected_key_values(
    keys: Sequence[str], selection: Selection, names: Sequence[str], values: VersionValues
) -> list[tuple[str | None, ...]]:
    """Each distinct combination of key values the selected components hold."""
    columns = [
        names
        if key == COMPONENT_KEY
        else [selection.component_type] * len(names)
        if key == COMPONENT_TYPE_KEY
        else values.read_references(selection.component_type, key, names)
        for key in keys
    ]
    return list(dict.fromkeys(zip(*columns, strict=True))) if keys else [()]


def _read_key_or_default(
    held: str | None, component_type: str, key: str, framework: str
) -> str | None:
    """Storage reads a key a component leaves unset as null; the engine reads its default."""
    if held is not None or key in (COMPONENT_KEY, COMPONENT_TYPE_KEY):
        return held
    parameter = _find_parameter(component_type, key, framework)
    return None if parameter is None or parameter.default is None else str(parameter.default)


def _calculate_cell_count(
    expression: Expression, values: VersionValues, record: NetworkRecord, is_in_mean: bool = False
) -> int:
    """Matched components × time steps, summed over the grids the formula reads. A measure
    with no selection counts every component it covers, and a built-in what its formula
    reads. ``is_in_mean`` counts every call as inside a mean over time."""
    steps = len(record.timesteps)
    total = 0
    by_selection: dict[int, int] = {}
    in_mean = {
        id(inner)
        for call in iterate_calls(expression)
        if call.function == "mean" and call.over != COMPONENTS
        for inner in iterate_calls(call.arguments[0])
    }
    for call in iterate_calls(expression):
        expansions = list_built_in_expansions(values.framework, call)
        if expansions:
            inside = is_in_mean or id(call) in in_mean
            total += sum(_calculate_cell_count(held, values, record, inside) for held in expansions)
            if call.arguments:
                by_selection[id(call.arguments[0])] = 0
            continue
        measure = find_declared(values.framework, call.function)
        if measure is None or not measure.is_per_component:
            continue
        grids = measure.grids_read_in_mean if is_in_mean or id(call) in in_mean else None
        width = steps * grids if grids is not None else steps if measure.is_over_time else 1
        if call.arguments:
            by_selection[id(call.arguments[0])] = width
        else:
            total += _calculate_component_count(measure, record) * width
    for reference in iterate_references(expression):
        if isinstance(reference, Quantity):
            width = steps if _is_over_time(reference, values) else 1
        else:
            width = by_selection.get(id(reference), steps)
        total += len(values.list_matches(reference)) * width
    return total


def _is_over_time(quantity: Quantity, values: VersionValues) -> bool:
    facts = find_attribute_facts(quantity, values)
    return facts is not None and facts.is_over_time


def _build_key_values(
    key: str, cells: Cells, values: VersionValues, framework: str
) -> tuple[str | None, ...]:
    if cells.components is None:
        raise InvalidValueQueryError("group_by", "the formula has no components to group")
    if key == COMPONENT_KEY:
        return cells.components
    if key == COMPONENT_TYPE_KEY:
        return cells.component_types
    held: list[str | None] = [None] * len(cells.components)
    for component_type in dict.fromkeys(cells.component_types):
        found = _get_group_key(key, component_type, values, framework)
        rows = [row for row, kind in enumerate(cells.component_types) if kind == component_type]
        names = [cells.components[row] for row in rows]
        read = values.read_references(component_type, found.attribute, names)
        if found.step is not None:
            read = values.read_references(
                found.owner, found.step, [target or "" for target in read]
            )
        for row, value in zip(rows, read, strict=True):
            held[row] = value
    return tuple(held)


def _validate_key(
    key: str, component_types: Sequence[str], values: VersionValues, framework: str
) -> None:
    if key in (COMPONENT_KEY, COMPONENT_TYPE_KEY):
        return
    for component_type in component_types:
        _get_group_key(key, component_type, values, framework)


def _get_group_key(key: str, component_type: str, values: VersionValues, framework: str) -> _Key:
    found = _find_key(component_type, key, values, framework)
    parameter = None if found is None else found.parameter
    is_text = parameter is None or parameter.value_type in (ValueType.STRING, ValueType.BOOL)
    if found is None or found.facts.is_over_time or not is_text:
        raise InvalidValueQueryError(
            "group_by", f"{component_type} components hold no {key!r} as one text value"
        )
    return found


def _find_unit(expression: Expression, values: VersionValues, framework: str) -> str | None:
    measure = _find_measure_call(expression, values.framework, with_built_ins=True)
    if measure is not None:
        return measure.unit
    if not isinstance(expression, Quantity):
        return None
    parameter = _find_parameter(_find_owner(expression, values), expression.attribute, framework)
    return None if parameter is None else parameter.unit
