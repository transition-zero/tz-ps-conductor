"""What ``Project.read_grouped_values`` reads of one version for a formula: the plan that
answers it in storage, and the key values of the rows that plan answers."""

from __future__ import annotations

import math
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import replace
from typing import NamedTuple

import numpy as np
import numpy.typing as npt
from tz_ps_datawarehouse import AggregateCells, AggregateOutOfMemoryError, ExpressionAggregate
from tz_ps_expression_sql import (
    AggregateGrouping,
    AggregatePlan,
    StoredLeaf,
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
    VersionValues,
    build_derived_shape,
    find_declared,
    find_derived_hours,
    is_measure,
    is_one_name,
    iterate_calls,
    iterate_references,
    list_built_in_expansions,
    list_derived_form_problems,
    list_measure_reads,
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
    GroupedColumn,
    GroupedSeries,
    Measure,
    NetworkDocument,
    NetworkRecord,
    OverTime,
    ParameterType,
    ReducedTime,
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

from tz_ps_conductor.errors import (
    ConductorError,
    InvalidFormulaError,
    InvalidValueQueryError,
    NetworkNotSolvedError,
    QueryTooLargeError,
    UnlabelledFormulaError,
)
from tz_ps_conductor.expression_checks import (
    has_result_reference,
    is_result_function,
    list_expanded_parts,
)
from tz_ps_conductor.grouped_values import (
    Groups,
    PreCombined,
    build_grouped_values,
    build_shared_groups,
    build_time_window,
    calculate_rank_weights,
    validate_answer_size,
    validate_value_query,
)
from tz_ps_conductor.planned_reads import PlannedReads
from tz_ps_conductor.read_limits import ReadLimits, calculate_read_numbers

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

_UNIT_KEEPING = frozenset({"sum", "mean", "min", "max", "abs"})
_UNIT_CHANGING_HOURS = {"sum": 0, "mean": 1}
"""What each reduction over time must not be given, as ``find_derived_hours`` counts it: a
sum weights a power by its hours into an energy, and a mean divides an energy by them into
a power."""


ReadAggregate = Callable[[AggregatePlan], ExpressionAggregate]
type KeyValues = Mapping[str, tuple[str | None, ...]]


def read_value_plan(
    stored: NetworkDocument,
    values: VersionValues,
    query: ValueQuery,
    plans: PlannedReads[PlannedRead],
    limits: ReadLimits,
) -> PlannedValues:
    """Plans every formula of ``query`` against ``stored``, before storage reads anything,
    and refuses a read or an answer too large to make."""
    validate_value_query(query)
    source = _Source(stored, values, plans)
    formulas = tuple(_build_planned_formulas(source, query))
    shared = _find_shared_shape(formulas, query)
    if shared is not None:
        validate_answer_size(*shared)
    numbers = sum(_calculate_formula_numbers(formula) for formula in formulas)
    numbers += 0 if shared is None else math.prod(shared)
    limits.validate_read_size(numbers)
    shares = _calculate_count_grid_shares(formulas, limits.largest_read_numbers - numbers)
    formulas = tuple(map(_set_count_grid_share, formulas, shares))
    numbers += sum(shares)
    return PlannedValues(
        stored.record, query, formulas, limits.calculate_reservation_bytes(numbers)
    )


def read_grouped_values(planned: PlannedValues, read_aggregate: ReadAggregate) -> GroupedValues:
    answers = [_read_formula(planned, formula, read_aggregate) for formula in planned.formulas]
    if not planned.query.expressions:
        return answers[0]
    keys, laid_out = build_shared_groups(
        [Groups(answer.time, answer.keys, answer.series) for answer in answers]
    )
    return replace(
        answers[0],
        results_run_id=next(
            (answer.results_run_id for answer in answers if answer.results_run_id is not None),
            None,
        ),
        varies_over_time=any(answer.varies_over_time for answer in answers),
        time=next((answer.time for answer in answers if answer.time is not None), None),
        keys=keys,
        series=laid_out[0],
        ignored_page_keys=tuple(
            sorted({key for answer in answers for key in answer.ignored_page_keys})
        ),
        columns=tuple(
            GroupedColumn(
                answer.expression, answer.unit, answer.component_types, series, answer.time
            )
            for answer, series in zip(answers, laid_out, strict=True)
        ),
    )


class _Source(NamedTuple):
    """The version a request reads, and the plans already made of it."""

    stored: NetworkDocument
    values: VersionValues
    plans: PlannedReads[PlannedRead]


class PlannedRead(NamedTuple):
    """A formula planned against one version, before storage reads anything. ``query`` is
    the request with a window over an answer with no time axis already applied to the
    plan."""

    query: ValueQuery
    compiled: AggregatePlan | None
    grouped: _GroupedRead | None
    unit: str | None
    has_result_reference: bool
    ignored_page_keys: tuple[str, ...]
    has_measure_read: bool

    def can_be_kept(self) -> bool:
        """A measure backfill adds rows to a version's run values under the same id, and
        the plan lists the components those rows name or holds their numbers."""
        return self._find_plan() is not None and not self.has_measure_read

    def calculate_component_entries(self) -> int:
        plan = self._find_plan()
        return 0 if plan is None else plan.calculate_component_entries()

    def _find_plan(self) -> AggregatePlan | None:
        return self.compiled if self.grouped is None else self.grouped.plan


class _CountedFilter(NamedTuple):
    """A count of a filter, which reads no formula: the components it counts, in order,
    and the value of each key for each."""

    component_type: str
    names: tuple[str, ...]
    key_values: KeyValues
    ignored_page_keys: tuple[str, ...]


class _PlannedFormula(NamedTuple):
    """One formula of a query. ``position`` is its place in ``expressions``, None for a
    query of one formula."""

    position: int | None
    query: ValueQuery
    planned: PlannedRead | _CountedFilter


class PlannedValues(NamedTuple):
    """A value query planned against one version, and the bytes its read holds while it
    runs. It holds no stored document, because a query waits for its bytes holding it."""

    record: NetworkRecord
    query: ValueQuery
    formulas: tuple[_PlannedFormula, ...]
    reservation_bytes: int
    run_values_revision: str = ""
    """What ``read_run_values_revision`` answered before the plan was made. It is part of
    the key this plan's answer is stored and found under, and the write is guarded on it."""


def _build_planned_formulas(source: _Source, query: ValueQuery) -> list[_PlannedFormula]:
    """Raises UnlabelledFormulaError only where no formula has a problem of its own, so the
    answer does not depend on the order the formulas are sent in."""
    planned: list[_PlannedFormula] = []
    unlabelled: UnlabelledFormulaError | None = None
    for position, alone in _list_formula_queries(query):
        try:
            planned.append(_build_planned_formula(source, alone, position))
        except UnlabelledFormulaError as refusal:
            unlabelled = unlabelled or refusal
    if unlabelled is not None:
        raise unlabelled
    return planned


def _list_formula_queries(query: ValueQuery) -> list[tuple[int | None, ValueQuery]]:
    if not query.expressions:
        return [(None, query)]
    return [
        (position, replace(query, expression=expression, expressions=()))
        for position, expression in enumerate(query.expressions)
    ]


def _build_planned_formula(
    source: _Source, query: ValueQuery, position: int | None
) -> _PlannedFormula:
    with _locate_formula(position):
        stored, values, plans = source
        if not query.expression and query.filter is not None:
            counted = _read_counted_filter(stored.record, values, query)
            _validate_count_answer_size(counted, query)
            return _PlannedFormula(position, query, counted)
        planned = plans.read_plan(stored, query, lambda: _build_formula_plan(stored, values, query))
        if planned.grouped is not None:
            _validate_grouped_answer_size(planned.grouped, planned.query)
        return _PlannedFormula(position, query, planned)


@contextmanager
def _locate_formula(position: int | None) -> Iterator[None]:
    try:
        yield
    except UnlabelledFormulaError as refusal:
        if position is None:
            raise
        raise UnlabelledFormulaError(
            refusal.problems, refusal.dimension, f"expressions.{position}"
        ) from refusal
    except InvalidFormulaError as refusal:
        if position is None:
            raise
        raise InvalidFormulaError(refusal.problems, f"expressions.{position}") from refusal


def _validate_count_answer_size(counted: _CountedFilter, query: ValueQuery) -> None:
    grid = _find_grid_shape(counted.key_values, query)
    if grid is not None:
        _validate_grid_size(grid, query)
        return
    groups = _calculate_answer_groups(counted.key_values, len(counted.names), query)
    validate_answer_size(groups, _calculate_sign_factor(query))


def _validate_grouped_answer_size(found: _GroupedRead, query: ValueQuery) -> None:
    assert found.plan.grouping is not None, "a grouped read carries its grouping"
    grid = _find_read_grid_shape(found, query)
    if grid is not None:
        _validate_grid_size(grid, query)
        return
    groups = _calculate_answer_groups(found.key_values, found.plan.grouping.count, query)
    validate_answer_size(groups, _calculate_answer_columns(found.plan, query))


def _validate_grid_size(grid: tuple[int, int], query: ValueQuery) -> None:
    rows, width = grid
    validate_answer_size(rows, width * _calculate_sign_factor(query))


def _calculate_formula_numbers(formula: _PlannedFormula) -> int:
    """The numbers this process holds for the formula's rows: a count of a filter holds one
    for each component it counts, a single aggregate one number, and a grouped read its
    arrays."""
    planned = formula.planned
    if isinstance(planned, _CountedFilter):
        grid = _find_grid_shape(planned.key_values, formula.query)
        return len(planned.names) + _calculate_grid_numbers(grid, formula.query)
    if planned.grouped is None:
        return 1
    grouping = planned.grouped.plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    read = calculate_read_numbers(
        grouping.answered_count, _build_read_axis(planned.grouped.plan, grouping).width
    )
    grid = _find_read_grid_shape(planned.grouped, formula.query)
    return read + _calculate_grid_numbers(grid, formula.query)


def _calculate_count_grid_shares(
    formulas: Sequence[_PlannedFormula], spare_numbers: int
) -> list[int]:
    """What each formula reserves for the grid a count lays out once it answers: the most
    its grid may hold, cut to what the budget has left after the reads."""
    shares = []
    for formula in formulas:
        shares.append(min(_calculate_count_grid_numbers(formula), spare_numbers))
        spare_numbers -= shares[-1]
    return shares


def _set_count_grid_share(formula: _PlannedFormula, share: int) -> _PlannedFormula:
    """A copy, because the plan itself is kept for the next request."""
    planned = formula.planned
    if isinstance(planned, _CountedFilter) or planned.grouped is None:
        return formula
    grouped = planned.grouped._replace(count_grid_numbers=share)
    return formula._replace(planned=planned._replace(grouped=grouped))


def _calculate_count_grid_numbers(formula: _PlannedFormula) -> int:
    """The most a count of a formula may lay out once it answers. A count answers only the
    groups that hold a value, so this bounds the grid without refusing for it: a count
    whose grid may outgrow the budget reserves all of it, runs alone, and is refused once
    it answers a grid larger than that."""
    planned = formula.planned
    if isinstance(planned, _CountedFilter) or planned.grouped is None:
        return 0
    if formula.query.aggregate is not Aggregate.COUNT:
        return 0
    grid = _find_grid_shape(planned.grouped.key_values, formula.query)
    return _calculate_grid_numbers(grid, formula.query)


def _calculate_grid_numbers(grid: tuple[int, int] | None, query: ValueQuery) -> int:
    if grid is None:
        return 0
    rows, width = grid
    return rows * width * _calculate_sign_factor(query)


def _find_read_grid_shape(found: _GroupedRead, query: ValueQuery) -> tuple[int, int] | None:
    """A count answers only the groups that hold a value, which the plan cannot know, so
    its grid is checked once the read answers."""
    if query.aggregate is Aggregate.COUNT:
        return None
    return _find_grid_shape(found.key_values, query)


def _find_grid_shape(key_values: KeyValues, query: ValueQuery) -> tuple[int, int] | None:
    """The most rows and columns of the grid an answer of two or more keys and no time key
    is laid out as: each combination of the later keys across every value of the first."""
    keys = _list_keys(query)
    if TIME_KEY in query.group_by or len(keys) < 2:
        return None
    first, *later = keys
    combinations = len(set(zip(*(key_values[key] for key in later), strict=True)))
    bound = math.prod(_calculate_key_width(key_values, query, key) for key in later)
    return min(combinations, bound), _calculate_key_width(key_values, query, first)


def _find_shared_shape(
    formulas: Sequence[_PlannedFormula], query: ValueQuery
) -> tuple[int, int] | None:
    """The rows and columns of the grid a query of several formulas lays every formula out
    on: each value of the second key, if any, once for each formula, across each value of
    the first key that any formula holds."""
    if not query.expressions:
        return None
    held = [_list_formula_key_values(formula) for formula in formulas]
    first, *later = _list_keys(query)
    rows = len(formulas) * math.prod(_calculate_label_count(held, key) for key in later)
    return rows, _calculate_label_count(held, first)


def _list_formula_key_values(formula: _PlannedFormula) -> KeyValues:
    planned = formula.planned
    if isinstance(planned, _CountedFilter):
        return planned.key_values
    return {} if planned.grouped is None else planned.grouped.key_values


def _calculate_label_count(held: Sequence[KeyValues], key: str) -> int:
    return len({label for key_values in held for label in key_values.get(key, ())})


def _read_formula(
    planned: PlannedValues, formula: _PlannedFormula, read_aggregate: ReadAggregate
) -> GroupedValues:
    with _locate_formula(formula.position):
        if isinstance(formula.planned, _CountedFilter):
            return _build_filter_count(planned.record, formula.planned, formula.query)
        return _read_planned(planned.record, formula.planned, read_aggregate)


def _read_counted_filter(
    record: NetworkRecord, values: VersionValues, query: ValueQuery
) -> _CountedFilter:
    assert query.filter is not None, "a count of a filter reads the filter's keys"
    framework = record.framework_name
    kept = _read_kept_names(query.filter, values, framework)
    component_type = query.filter.component_type
    paged, ignored = _read_names_the_page_keeps(
        component_type, query.page_conditions, values, framework
    )
    for key in _list_keys(query):
        _validate_key(key, (component_type,), values, framework)
    names = tuple(sorted(kept if paged is None else kept & paged))
    ones = _build_count_cells(names, component_type)
    key_values = {key: _build_key_values(key, ones, values, framework) for key in _list_keys(query)}
    return _CountedFilter(component_type, names, key_values, tuple(sorted(ignored)))


def _build_formula_plan(
    stored: NetworkDocument, values: VersionValues, query: ValueQuery
) -> PlannedRead:
    record = stored.record
    framework = record.framework_name
    expression, shape = _parse_checked(query.expression, values)
    # A filter, a page or a window narrows what is read, never the unit.
    unit = _find_query_unit(expression, query, values, framework)
    # A window over an answer with no time axis narrows the snapshots the formula reads.
    is_windowed = not shape.has_time and query.time != TimeWindow()
    if is_windowed:
        start, stop, _ = build_time_window(query.time, values.timestep_count, by_time=False)
        values = values.build_windowed(start, stop)
        query = replace(query, time=TimeWindow())
    if query.filter is not None:
        kept = _read_kept_names(query.filter, values, framework)
        expression = _build_filtered_expression(expression, query.filter.component_type, kept)
    page = _Page(query.page_conditions, values, framework)
    expression = _build_paged_expression(expression, page)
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
    if query.page_conditions:
        values = values.build_narrowed(page.read_kept_names)
    # A plain measure reads the whole period from storage.
    compiled = _find_aggregate_plan(expression, values, query)
    grouped = (
        None if compiled is not None else _find_grouped_plan(expression, values, query, framework)
    )
    if compiled is None and grouped is None:
        raise _build_unanswerable(expression, values, query)
    return PlannedRead(
        query,
        compiled,
        grouped,
        unit,
        is_solved and has_result_reference(expression, values, values.framework),
        page.list_ignored_keys(),
        bool(list_measure_reads(expression, values.framework)),
    )


def _read_planned(
    record: NetworkRecord, planned: PlannedRead, read_aggregate: ReadAggregate
) -> GroupedValues:
    query = planned.query
    try:
        if planned.compiled is not None:
            groups, component_types, varies_over_time = _read_aggregate_groups(
                planned.compiled, query, read_aggregate
            )
        else:
            assert planned.grouped is not None, "one of the two reads answers the request"
            groups, component_types, varies_over_time = _read_grouped_plan(
                planned.grouped, query, read_aggregate
            )
    except AggregateOutOfMemoryError as refusal:
        raise _build_out_of_memory(refusal) from refusal
    run_id = record.metadata.get(RESULTS_RUN_ID)
    return GroupedValues(
        version_id=record.version.version_id,
        results_run_id=run_id if isinstance(run_id, str) and planned.has_result_reference else None,
        expression=query.expression,
        unit=planned.unit,
        varies_over_time=varies_over_time,
        component_types=component_types,
        aggregate=query.aggregate,
        time=groups.time,
        keys=groups.keys,
        series=groups.series,
        ignored_page_keys=planned.ignored_page_keys,
    )


def _build_unanswerable(
    expression: Expression, values: VersionValues, query: ValueQuery
) -> ConductorError:
    """Storage is the one way a value query is answered, so a formula no plan compiles and
    a request no plan carries both fail here."""
    plan = _build_plan(expression, values, query)
    if isinstance(plan, UnsupportedPart):
        problems = (ConstraintProblem(0, "expression", plan.reason, plan.position, plan.end),)
        if plan.unlabelled_dimension is not None:
            return UnlabelledFormulaError(problems, plan.unlabelled_dimension)
        return InvalidFormulaError(problems)
    if query.aggregate is Aggregate.COUNT:
        return InvalidValueQueryError("aggregate", "the formula has no components to count")
    return InvalidValueQueryError("group_by", "the formula has no components to group")


def _build_out_of_memory(refusal: AggregateOutOfMemoryError) -> QueryTooLargeError:
    """One compiled formula asked DuckDB for more memory than this warehouse's cap allows.
    Storage is the one way a value query is answered, so the request fails here."""
    return QueryTooLargeError(
        "the formula needs more memory than one query may take. Narrow the time window, "
        f"which the read follows, or narrow the components with a selection or a filter "
        f"({refusal})"
    )


_TIMESTEP_COUNTING_REDUCTIONS = frozenset({"sum", "count"})
"""The reductions over time whose answer counts the timesteps, so neither may read an input
the version holds no series for as one static number.

A sum over time of one number repeated is that number times the horizon's weighting, and a
count over time counts one cell for each timestep. A mean, a maximum and a minimum of one
number repeated are that number, so those three read the version's own series."""


class _PlanChoice(NamedTuple):
    plan: AggregatePlan | UnsupportedPart
    declared: AggregatePlan | UnsupportedPart


def _build_plan(
    expression: Expression, values: VersionValues, query: ValueQuery
) -> AggregatePlan | UnsupportedPart:
    return _build_plan_choice(expression, values, query).plan


def _build_plan_choice(
    expression: Expression, values: VersionValues, query: ValueQuery
) -> _PlanChoice:
    """The plan this request compiles to, and the plan of what each attribute may hold.

    A plan may read what the version holds rather than what each attribute may hold, so a
    leaf the version stores no series for is one number for each component. That short read
    is what makes a chart of such a value draw, because the long read crosses the one number
    with every timestep. It is safe where the formula still varies over time after it and
    weighs each timestep alike, or where no answered number counts or names the timesteps,
    so the formula is planned against the declared capability first: that plan says which
    reduction over time the request takes, which the value's own unit can decide.
    """
    declared = build_aggregate_plan(expression, values)
    unchanged = _PlanChoice(declared, declared)
    if isinstance(declared, UnsupportedPart) or not declared.has_time:
        return unchanged
    read = values.build_as_read()
    if not _can_read_shorter(declared, read):
        return unchanged
    if _holds_a_reduction_that_counts_the_timesteps(expression, values.framework):
        return unchanged
    if not _can_keep_time(declared, read) and not _is_answered_without_timesteps(query, declared):
        return unchanged
    short = build_aggregate_plan(expression, read)
    if isinstance(short, UnsupportedPart) or not _can_take_short_plan(query, declared, short):
        return unchanged
    return _PlanChoice(short, declared)


def _can_read_shorter(plan: AggregatePlan, read: VersionValues) -> bool:
    """Whether the short read turns any stored leaf of ``plan`` into one number for each
    component. Where it turns none, both plans are the same and the second is not built."""
    return any(_is_read_as_one_number(leaf, read) for leaf in plan.stored)


def _can_keep_time(plan: AggregatePlan, read: VersionValues) -> bool:
    """Whether the short plan may still vary over time, so that it is worth building for a
    request that names or counts the timesteps."""
    return bool(plan.by_timestep) or any(
        leaf.is_over_time and not _is_read_as_one_number(leaf, read) for leaf in plan.stored
    )


def _is_read_as_one_number(leaf: StoredLeaf, read: VersionValues) -> bool:
    if leaf.is_measure or leaf.component_type is None or not leaf.is_over_time:
        return False
    facts = read.find_attribute(leaf.component_type, leaf.name)
    return facts is not None and not facts.is_over_time


def _can_take_short_plan(query: ValueQuery, declared: AggregatePlan, short: AggregatePlan) -> bool:
    """A short plan with no time axis left answers one repeated number, which only a request
    that counts and names no timestep reads the same, where every snapshot weighs
    something."""
    if short.has_time:
        return _is_alike_over_time(declared, short)
    return _has_weight_at_every_snapshot(declared) and _is_answered_without_timesteps(
        query, declared
    )


def _has_weight_at_every_snapshot(plan: AggregatePlan) -> bool:
    """For the plan and for each reduction inside it. A snapshot of weight zero turns an
    infinity into a NaN, and where every snapshot weighs nothing a mean holds no value, but
    one number read with no snapshot under it holds the number."""
    weightings = (plan.weighting, *(leaf.weighting for leaf in plan.reduced))
    return all(weight > 0 for weighting in weightings for weight in weighting)


def _is_alike_over_time(declared: AggregatePlan, short: AggregatePlan) -> bool:
    """Whether a short plan that still varies over time answers each timestep as the
    declared plan does. Its cells are the same, but a static value no longer carries its
    weighting or its hours, so the plan may take another leaf's. A reduction written inside
    the formula then reduces one number rather than a series, and reads no weight."""
    is_weighed_alike = short.weighting == declared.weighting and short.hours == declared.hours
    return is_weighed_alike and not declared.reduced


def _is_answered_without_timesteps(query: ValueQuery, plan: AggregatePlan) -> bool:
    """Whether this request answers no number that counts or names the timesteps. A time key
    answers one number for each timestep and a window names the ones it keeps, so each needs
    the axis a short read removes. A sum over time counts the timesteps, where a mean, a
    maximum and a minimum of one repeated number answer that number."""
    if TIME_KEY in query.group_by or query.time != TimeWindow():
        return False
    return _build_reduction_over_time(query, plan) is not OverTime.SUM


def _build_reduction_over_time(query: ValueQuery, plan: AggregatePlan) -> OverTime:
    """How the answer reduces over time: what the query names, or what the value's unit
    decides, which is a sum for a value already in energy and a mean for anything else.
    ``build_grouped_values`` reads the same rule from the cells it is given."""
    return query.over_time or (OverTime.SUM if plan.hours == 1 else OverTime.MEAN)


def _holds_a_reduction_that_counts_the_timesteps(
    expression: Expression, framework: Framework
) -> bool:
    """Whether any part of ``expression`` reduces a value over time in a way that counts the
    timesteps. A built-in is read through its own formula, because that is what the plan
    compiles."""
    return any(
        call.function in _TIMESTEP_COUNTING_REDUCTIONS and call.over != COMPONENTS
        for call in iterate_calls(expression)
    ) or any(
        _holds_a_reduction_that_counts_the_timesteps(expansion, framework)
        for call in iterate_calls(expression)
        if _holds_a_formula(framework, call)
        for expansion in list_built_in_expansions(framework, call)
    )


def _holds_a_formula(framework: Framework, call: Call) -> bool:
    """Whether the plan expands this call into a formula of its own, which a measure and
    every other function do not."""
    return find_declared(framework, call.function) is not None and not is_measure(
        framework, call.function
    )


def _find_aggregate_plan(
    expression: Expression, values: VersionValues, query: ValueQuery
) -> AggregatePlan | None:
    """The plan that answers this request in storage, or None where no plan answers it
    this way.

    Only a request for one number takes this path: the formula states its own reduction,
    nothing is grouped and the query counts nothing. A formula that states no reduction
    takes ``_find_grouped_plan`` instead, which lets the query reduce it. A count reads
    the components the formula answers over, which one number does not carry.

    A time window reaches here already applied to ``values``, so the formula reduces the
    snapshots the window names.
    """
    if query.group_by or query.aggregate is Aggregate.COUNT:
        return None
    plan = _build_plan(expression, values, query)
    if isinstance(plan, UnsupportedPart) or plan.reduction is None:
        return None
    return plan


def _read_aggregate_groups(
    plan: AggregatePlan, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """The one number storage worked out, grouped by the same code every other value
    query's cells go through."""
    answer = _read_aggregate(plan, read_aggregate).cells.read_one()
    cells = Cells(
        np.full((1, 1), 0.0 if answer.value is None else answer.value),
        np.full((1, 1), answer.is_held),
        None,
    )
    return build_grouped_values(cells, {}, query), (), False


def _read_aggregate(plan: AggregatePlan, read_aggregate: ReadAggregate) -> ExpressionAggregate:
    """A zero divisor that storage raises reaches the caller in the one form a transport
    maps."""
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
    group_types: tuple[str, ...] = ()
    """For a count, the component type of each group: a count groups each type apart, so
    it names only the types it counted."""
    keyless_types: tuple[tuple[str, str], ...] = ()
    """For a count, each type that holds no key of the query, with its refusal, which
    stands only once a component of that type is counted."""
    declared_time: ReducedTime | None = None
    """The time the declared plan answers, where the plan read its time axis away. The short
    read changes what is read, never what the answer says about time."""
    count_grid_numbers: int = 0
    """For a count, the numbers this request reserved for the grid it lays out."""


def _find_grouped_plan(
    expression: Expression, values: VersionValues, query: ValueQuery, framework: str
) -> _GroupedRead | None:
    """The plan that answers this request in storage as one figure for each group, or None
    where no plan answers the formula.

    The formula states no reduction of its own here: the query reduces it, over the
    components of each group and then over time. Storage combines the components of a group
    and answers one row for each group and timestep, so the rows grow with the groups and
    with the horizon, and ``ReadLimits.validate_read_size`` bounds them. Where the query
    needs no row for each timestep, ``_find_statement_reduction`` has storage reduce over
    time as well, and the rows then grow with the groups alone.

    Each row also carries how many cells it counts and the part of it below zero, so a
    caller that folds several rows into one group still answers the mean of their cells
    and the sign split of their values.
    """
    choice = _build_plan_choice(expression, values, query)
    plan = choice.plan
    if isinstance(plan, UnsupportedPart) or plan.reduction is not None:
        return None
    keys = _list_keys(query)
    if not plan.has_components:
        return _build_shared_read(plan, query, keys)
    names = tuple(key.name for key in plan.components)
    component_types = tuple(key.component_type for key in plan.components)
    if not names:
        _validate_keys_of_references(expression, values, query, framework)
    is_count = query.aggregate is Aggregate.COUNT
    keyless = _build_keyless_refusals(keys, component_types, values, framework) if is_count else {}
    rows = _build_key_rows_less_keyless(keys, names, component_types, values, framework, keyless)
    if is_count:
        rows = [(*row, kind) for row, kind in zip(rows, component_types, strict=True)]
    combinations = list(dict.fromkeys(rows))
    index = {combination: position for position, combination in enumerate(combinations)}
    reduced = _find_statement_reduction(plan, query)
    return _GroupedRead(
        build_grouped_plan(
            plan,
            _build_grouped_aggregate(query, reduced),
            [index[row] for row in rows],
            len(combinations),
            window=_find_read_window(plan, query),
            over_time=reduced,
            is_split_by_sign=query.split_by_sign,
            bucket_starts=None if reduced is None else _find_bucket_starts(plan, query),
            key_groups=_build_key_groups(combinations, query, reduced),
        ),
        {
            key: tuple(combination[position] for combination in combinations)
            for position, key in enumerate(keys)
        },
        tuple(sorted(set(component_types))),
        tuple(str(combination[-1]) for combination in combinations) if is_count else (),
        tuple(keyless.items()),
        _find_declared_time(choice, query),
    )


def _find_declared_time(choice: _PlanChoice, query: ValueQuery) -> ReducedTime | None:
    plan, declared = choice
    if isinstance(plan, UnsupportedPart) or isinstance(declared, UnsupportedPart):
        return None
    if plan.has_time or not declared.has_time or query.aggregate is Aggregate.COUNT:
        return None
    over_time = _build_reduction_over_time(query, declared)
    return ReducedTime(0, declared.timestep_count, over_time, None)


def _find_statement_reduction(plan: AggregatePlan, query: ValueQuery) -> str | None:
    """The reduction the statement takes over time, where nothing the caller does afterwards
    needs a row for each timestep. None leaves the time axis to the caller.

    A time key keeps the axis in the answer, and a window narrows the rows before anything
    reduces them. A count answers one row for each group already, and counts each component
    once however many of its timesteps hold a cell, so there is nothing to reduce.

    Buckets of a time key are reduced here too, one row for each group and bucket, because
    the caller then holds a column for each bucket and not for each timestep."""
    if not plan.has_time or query.aggregate is Aggregate.COUNT:
        return None
    if TIME_KEY in query.group_by:
        if query.time.bucket_starts is None:
            return None
    elif query.time != TimeWindow():
        return None
    reduced = _build_reduction_over_time(query, plan)
    if reduced is OverTime.SUM and plan.hours not in (0, 1, None):
        # The caller refuses a sum of a value that is neither a power nor an energy.
        return None
    if not _can_fold_reduced_rows(query, reduced):
        return None
    return reduced.value


def _can_fold_reduced_rows(query: ValueQuery, over_time: OverTime) -> bool:
    """Whether what the caller does with the answered rows still holds once each row is one
    number rather than one number for each timestep.

    The caller folds rows in two places: the rank of a key's values reads the rows of every
    other key, and a limit that keeps ``other`` adds the rest of the rows together. Both
    folds add rows up, so a row that is a sum over the components and a sum over time folds
    the same either way: adding two such rows adds every cell behind them once.

    No other pair of reductions folds. Two groups summed over the components and averaged
    over time hold their cells at different timesteps, so each row divides by a weighting of
    its own: three carriers at unit weight holding ``[100, 100]``, ``[10, gap]`` and
    ``[gap, 20]`` answer 15 as one group, where adding the two reduced rows answers 30. The
    statement answers each value of a key as a group of its own for the rank instead, which
    ``_build_key_groups`` asks for, so only ``other`` still needs the rows.
    """
    if _can_add_reduced_rows(query, over_time):
        return True
    return not any(limit.other for limit in query.limits.values())


def _can_add_reduced_rows(query: ValueQuery, over_time: OverTime) -> bool:
    return query.aggregate is Aggregate.SUM and over_time is OverTime.SUM


def _build_key_groups(
    combinations: Sequence[tuple[str | None, ...]], query: ValueQuery, reduced: str | None
) -> list[list[int]]:
    """For each key, the key group of each group, where the statement reduces over time and
    the rank of a key cannot add the groups' rows up. Each key's values are numbered in the
    order the groups first hold them, which is the order ``build_grouped_values`` ranks."""
    keys = _list_keys(query)
    if reduced is None or len(keys) < 2 or _can_add_reduced_rows(query, OverTime(reduced)):
        return []
    key_groups: list[list[int]] = []
    first = len(combinations)
    for position in range(len(keys)):
        labels = [combination[position] for combination in combinations]
        index = {label: first + order for order, label in enumerate(dict.fromkeys(labels))}
        key_groups.append([index[label] for label in labels])
        first += len(index)
    return key_groups


def _find_bucket_starts(plan: AggregatePlan, query: ValueQuery) -> tuple[int, ...] | None:
    if TIME_KEY not in query.group_by:
        return None
    return build_time_window(query.time, plan.timestep_count, True)[2]


def _find_read_window(plan: AggregatePlan, query: ValueQuery) -> tuple[int, int] | None:
    """The timesteps the statement reads, where the query asks for fewer than the horizon.
    None where the formula varies over no time, because then there is nothing to narrow."""
    if not plan.has_time or query.time == TimeWindow():
        return None
    start, stop, _ = build_time_window(query.time, plan.timestep_count, TIME_KEY in query.group_by)
    return (start, stop)


def _build_grouped_aggregate(query: ValueQuery, over_time: str | None) -> str:
    """What storage combines the components of one group with. A mean takes the sum and the
    cells it counted, because a caller that folds several groups into one divides by the
    cells and not by the groups. Where the statement reduces over time, nothing folds and
    the mean is taken there, because the mean over time of the sums is not the mean over
    time of the means."""
    if query.aggregate is Aggregate.MEAN and over_time is None:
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
            plan,
            _build_grouped_aggregate(query, None),
            (),
            1,
            window=_find_read_window(plan, query),
            is_split_by_sign=query.split_by_sign,
        ),
        {},
        (),
    )


def _build_keyless_refusals(
    keys: Sequence[str], component_types: Sequence[str], values: VersionValues, framework: str
) -> dict[str, str]:
    refusals: dict[str, str] = {}
    for component_type in dict.fromkeys(component_types):
        try:
            for key in keys:
                _validate_key(key, (component_type,), values, framework)
        except InvalidValueQueryError as refusal:
            refusals[component_type] = str(refusal)
    return refusals


def _build_key_rows_less_keyless(
    keys: Sequence[str],
    names: Sequence[str],
    component_types: Sequence[str],
    values: VersionValues,
    framework: str,
    keyless: Mapping[str, str],
) -> list[tuple[str | None, ...]]:
    """A component of a type in ``keyless`` holds no key, so it reads none."""
    keyed = [row for row, kind in enumerate(component_types) if kind not in keyless]
    found = iter(
        _build_key_rows(
            keys,
            [names[row] for row in keyed],
            [component_types[row] for row in keyed],
            values,
            framework,
        )
    )
    unkeyed = (None,) * len(keys)
    return [unkeyed if kind in keyless else next(found) for kind in component_types]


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
    query's limits here."""
    plan = found.plan
    grouping = plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    if grouping.aggregate == _COUNT:
        return _read_counted_plan(found, query, read_aggregate)
    if grouping.bucket_starts is not None:
        return _read_bucketed_plan(found, query, read_aggregate)
    has_time = _holds_a_time_axis(plan, grouping)
    read = _build_read_axis(plan, grouping)
    answered = _read_answered(found, query, read_aggregate)
    key_weights = _build_key_weights(answered, found)
    answered = answered.build_rows(grouping.count)
    cells = Cells(
        answered.numbers,
        answered.is_held,
        None,
        (),
        has_time,
        plan.hours if has_time else None,
        Weighting(plan.weighting_name, read.weighting) if has_time else None,
    )
    pre = answered.build_pre_combined(read)._replace(key_weights=key_weights)
    groups = build_grouped_values(cells, found.key_values, query, pre)
    if found.declared_time is not None:
        return groups._replace(time=found.declared_time), found.component_types, True
    if grouping.over_time is not None:
        groups = groups._replace(time=_build_reduced_time(plan, grouping.over_time))
    return groups, found.component_types, plan.has_time


def _read_bucketed_plan(
    found: _GroupedRead, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """The figures storage reduced over each bucket. The caller reads each bucket as one
    timestep of an energy, so its own reduction keeps each figure as it stands."""
    plan, grouping = found.plan, found.plan.grouping
    assert grouping is not None and grouping.bucket_starts is not None, "a bucketed read"
    assert grouping.over_time is not None, "only a reduction over time has buckets"
    starts = grouping.bucket_starts
    answered = _read_answered(found, query, read_aggregate)
    key_weights = _build_key_weights(answered, found)
    answered = answered.build_rows(grouping.count)
    cells = Cells(answered.numbers, answered.is_held, None, (), True, 1, None)
    each_bucket = replace(
        query,
        over_time=OverTime.SUM,
        time=TimeWindow(0, len(starts), tuple(range(len(starts)))),
    )
    read = _build_read_axis(plan, grouping)
    pre = answered.build_pre_combined(read)._replace(key_weights=key_weights)
    groups = build_grouped_values(cells, found.key_values, each_bucket, pre)
    start, stop = grouping.window or (0, plan.timestep_count)
    time = ReducedTime(start, stop - start, OverTime(grouping.over_time), starts)
    return groups._replace(time=time), found.component_types, True


def _build_reduced_time(plan: AggregatePlan, over_time: str) -> ReducedTime:
    """What the statement reduced over time, in the words the caller would have used had it
    reduced the rows itself. The statement only reduces where the query asks for no window
    and no time key, so the window is the whole horizon and it holds one bucket."""
    return ReducedTime(0, plan.timestep_count, OverTime(over_time), None)


class _ReadAxis(NamedTuple):
    """The timesteps the answered arrays hold, and the horizon's weighting over those same
    timesteps. A statement that reads a time window answers that window alone, so the arrays
    hold no column for a timestep nothing read, and the request allocates what
    ``ReadLimits.validate_read_size`` counts.

    ``offset`` is where the arrays start in the horizon, because the statement names each
    answered timestep by its place there. ``timestep_count`` is the horizon itself, which
    the caller needs to read the query's window against the version rather than against
    these arrays; None where they hold every timestep or no time axis at all.
    """

    offset: int
    width: int
    timestep_count: int | None
    weighting: FloatGrid
    bucket_starts: tuple[int, ...] | None = None
    """Where each column is a bucket the statement reduced, named by its first timestep."""


def _build_read_axis(plan: AggregatePlan, grouping: AggregateGrouping) -> _ReadAxis:
    weighting = np.asarray(plan.weighting, dtype=np.float64)
    if grouping.bucket_starts is not None:
        count = len(grouping.bucket_starts)
        return _ReadAxis(0, count, count, np.ones(count), grouping.bucket_starts)
    if not _holds_a_time_axis(plan, grouping):
        return _ReadAxis(0, 1, None, weighting)
    if grouping.window is None:
        return _ReadAxis(0, plan.timestep_count, None, weighting)
    start, stop = grouping.window
    return _ReadAxis(start, stop - start, plan.timestep_count, weighting[start:stop])


def _holds_a_time_axis(plan: AggregatePlan, grouping: AggregateGrouping) -> bool:
    """Whether the answered arrays hold a column for each timestep. A count answers one row
    for each group however many of its timesteps hold a cell, and a statement that reduced
    the time axis away answers one number for each group, which the caller must not reduce a
    second time."""
    if grouping.aggregate == _COUNT or grouping.over_time is not None:
        return False
    return plan.has_time


class _Answered(NamedTuple):
    """The grid of one number for each group and timestep that storage answered, with the
    cells behind each number where a mean divides by them, and the part of it below zero
    where the query splits by sign. None where the query reads neither."""

    numbers: FloatGrid
    is_held: HeldGrid
    counts: FloatGrid | None
    negative: FloatGrid | None

    def build_pre_combined(self, read: _ReadAxis) -> PreCombined:
        return PreCombined(self.counts, self.negative, read.timestep_count)

    def build_rows(self, stop: int) -> _Answered:
        return _Answered(
            self.numbers[:stop],
            self.is_held[:stop],
            None if self.counts is None else self.counts[:stop],
            None if self.negative is None else self.negative[:stop],
        )


def _build_key_weights(answered: _Answered, found: _GroupedRead) -> dict[str, FloatGrid] | None:
    """What each value of each key ranks by, from the key groups the statement answered
    after the groups. None where it answered none, and the caller ranks from the groups."""
    grouping = found.plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    if not grouping.key_groups:
        return None
    weights = calculate_rank_weights(answered.numbers, answered.is_held, answered.negative)
    key_weights, first = {}, grouping.count
    for key, groups in zip(found.key_values, grouping.key_groups, strict=True):
        width = len(set(groups))
        key_weights[key] = weights[first : first + width]
        first += width
    return key_weights


def _read_answered(
    found: _GroupedRead, query: ValueQuery, read_aggregate: ReadAggregate
) -> _Answered:
    grouping = found.plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    read = _build_read_axis(found.plan, grouping)
    answered = _build_empty_answer(query, grouping.answered_count, read.width)
    for plan in _build_bucket_slices(found.plan):
        _set_cells(answered, _read_aggregate(plan, read_aggregate).cells, read)
    return answered


_SLICE_ROWS = 5_000_000
"""The group and timestep rows one bucketed statement groups before it folds the buckets.
DuckDB holds each of them in its hash table under the warehouse's memory cap, so a whole
year of a large network is read in slices of whole buckets."""


def _build_bucket_slices(plan: AggregatePlan) -> list[AggregatePlan]:
    grouping = plan.grouping
    assert grouping is not None, "a grouped read carries its grouping"
    if grouping.bucket_starts is None:
        return [plan]
    starts = grouping.bucket_starts
    stop = plan.timestep_count if grouping.window is None else grouping.window[1]
    bounds = (*starts, stop)
    widest = max(1, _SLICE_ROWS // max(grouping.answered_count, 1))
    slices, first = [], 0
    while first < len(starts):
        last = first + 1
        while last < len(starts) and bounds[last + 1] - bounds[first] <= widest:
            last += 1
        window = (bounds[first], bounds[last])
        sliced = replace(grouping, window=window, bucket_starts=starts[first:last])
        slices.append(replace(plan, grouping=sliced))
        first = last
    return slices


def _calculate_answer_groups(key_values: KeyValues, group_count: int, query: ValueQuery) -> int:
    """The most groups the answer can hold: each key's values, cut to its limit and its
    ``other``, crossed, and never more than the groups the read answers."""
    bound = math.prod(_calculate_key_width(key_values, query, key) for key in key_values)
    return min(group_count, bound)


def _calculate_key_width(key_values: KeyValues, query: ValueQuery, key: str) -> int:
    """The key's distinct values, cut to its limit and its ``other``."""
    distinct = len(set(key_values[key]))
    limit = query.limits.get(key)
    if limit is not None and distinct > limit.count:
        return limit.count + int(limit.other)
    return distinct


def _calculate_answer_columns(plan: AggregatePlan, query: ValueQuery) -> int:
    """One for each bucket of a time key, or one where the answer holds no time axis, and
    each counted twice where the query splits by sign."""
    columns = 1
    if plan.has_time and TIME_KEY in query.group_by:
        columns = len(build_time_window(query.time, plan.timestep_count, True)[2])
    return columns * _calculate_sign_factor(query)


def _calculate_sign_factor(query: ValueQuery) -> int:
    return 2 if query.split_by_sign else 1


def _build_empty_answer(query: ValueQuery, group_count: int, width: int) -> _Answered:
    """A mean reaches storage as a sum, so the query and not the plan says it divides."""
    shape = (group_count, width)
    counts = np.zeros(shape) if query.aggregate is Aggregate.MEAN else None
    negative = np.zeros(shape) if query.split_by_sign else None
    return _Answered(np.zeros(shape), np.zeros(shape, dtype=np.bool_), counts, negative)


def _set_cells(answered: _Answered, cells: AggregateCells, read: _ReadAxis) -> None:
    """Each answered number into its own place, by index rather than one row at a time: the
    columns arrive packed, so nothing here makes a Python object of a number. The read's
    offset takes each timestep back to its column, because the statement names a timestep by its
    place in the horizon while the arrays hold the window alone."""
    if not len(cells):
        # A formula that keeps no component answers no row, so every cell stays a gap.
        return
    assert cells.group is not None, "a grouped plan names the group of each number"
    rows = cells.group
    if cells.timestep is None:
        columns = np.zeros_like(rows)
    elif read.bucket_starts is not None:
        columns = np.searchsorted(np.asarray(read.bucket_starts), cells.timestep)
    else:
        columns = cells.timestep - read.offset
    answered.numbers[rows, columns] = cells.values
    answered.is_held[rows, columns] = cells.is_held
    if answered.counts is not None:
        answered.counts[rows, columns] = cells.counts
    # A split read whose every row is unheld answers no part below zero.
    if answered.negative is not None and cells.negative is not None:
        answered.negative[rows, columns] = cells.negative


def _read_counted_plan(
    found: _GroupedRead, query: ValueQuery, read_aggregate: ReadAggregate
) -> tuple[Groups, tuple[str, ...], bool]:
    """How many components each group holds. Storage counts the components of each group
    that hold a cell, and the groups fold into the query's own by adding those counts up:
    a component holds one combination of the keys, so no component is counted twice.
    """
    answered = _read_answered(found, query, read_aggregate)
    counted = answered.is_held.any(axis=1)
    types = tuple(sorted({found.group_types[row] for row in np.flatnonzero(counted)}))
    _validate_counted_types_hold_keys(found, types)
    summed = replace(query, aggregate=Aggregate.SUM)
    if not found.key_values:
        return _build_unkeyed_count(answered, summed), types, False
    cells = Cells(answered.numbers[counted], answered.is_held[counted], None, ())
    key_values = _build_counted_key_values(found.key_values, counted)
    _validate_count_grid_size(found, key_values, query)
    return build_grouped_values(cells, key_values, summed), types, False


def _validate_count_grid_size(
    found: _GroupedRead, key_values: KeyValues, query: ValueQuery
) -> None:
    numbers = _calculate_grid_numbers(_find_grid_shape(key_values, query), query)
    if numbers > found.count_grid_numbers:
        raise QueryTooLargeError(
            f"the answer lays out {numbers:,} numbers, more than the "
            f"{found.count_grid_numbers:,} the read budget has room for; group by a key of "
            "fewer values, or filter the components the formula reads"
        )


def _validate_counted_types_hold_keys(found: _GroupedRead, types: Sequence[str]) -> None:
    for component_type, refusal in found.keyless_types:
        if component_type in types:
            raise InvalidValueQueryError("group_by", refusal)


def _build_unkeyed_count(answered: _Answered, summed: ValueQuery) -> Groups:
    """A count of no component answers 0, not a gap."""
    groups = build_grouped_values(Cells(answered.numbers, answered.is_held, None, ()), {}, summed)
    if answered.is_held.any():
        return groups
    return groups._replace(series=(GroupedSeries((), (0.0,)),))


def _build_counted_key_values(
    key_values: Mapping[str, tuple[str | None, ...]], counted: npt.NDArray[np.bool_]
) -> dict[str, tuple[str | None, ...]]:
    """A group no component adds to holds no key, as a count of components gives none."""
    return {
        key: tuple(label for label, is_counted in zip(labels, counted, strict=True) if is_counted)
        for key, labels in key_values.items()
    }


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
    record: NetworkRecord, counted: _CountedFilter, query: ValueQuery
) -> GroupedValues:
    component_type, matched, key_values, ignored = counted
    groups = _build_count_groups(_build_count_cells(matched, component_type), key_values, query)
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
        ignored_page_keys=ignored,
    )


def _build_count_cells(names: tuple[str, ...], component_type: str) -> Cells:
    rows = len(names)
    return Cells(
        np.ones((rows, 1)), np.ones((rows, 1), dtype=np.bool_), names, (component_type,) * rows
    )


def _build_count_groups(ones: Cells, key_values: KeyValues, query: ValueQuery) -> Groups:
    groups = build_grouped_values(ones, key_values, replace(query, aggregate=Aggregate.SUM))
    if len(ones.values) or key_values:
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
    found = _find_condition_key(component_type, condition.key, values, framework)
    if found is None:
        raise InvalidValueQueryError(
            f"{field}.key",
            f"{component_type} components hold no {condition.key!r} as one input value; a key "
            "is an attribute or one step through a reference",
        )
    parameter = found.parameter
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


def _find_condition_key(
    component_type: str, key: str, values: VersionValues, framework: str
) -> _Key | None:
    """None unless the type holds the key as one input value."""
    found = _find_key(component_type, key, values, framework)
    if found is None or found.facts.is_over_time:
        return None
    if found.parameter is not None and found.parameter.is_output_field:
        return None
    return found


def _read_names_the_page_keeps(
    component_type: str,
    conditions: Sequence[FilterCondition],
    values: VersionValues,
    framework: str,
) -> tuple[frozenset[str] | None, set[str]]:
    """The components of one type that meet every page condition whose key the type holds,
    or None where it holds none of the keys, and the keys it does not hold."""
    matched = []
    ignored = set()
    for index, condition in enumerate(conditions):
        if _find_condition_key(component_type, condition.key, values, framework) is None:
            ignored.add(condition.key)
            continue
        matched.append(
            _read_condition_matches(
                component_type, condition, f"page_conditions.{index}", values, framework
            )
        )
    return (frozenset[str].intersection(*matched) if matched else None), ignored


class _Page:
    """A query's page conditions, read for each component type as the formula reaches it:
    a type a reference names, and a type a measure called with no selection holds a value
    for, which only its read can say."""

    def __init__(
        self, conditions: Sequence[FilterCondition], values: VersionValues, framework: str
    ) -> None:
        self._conditions = conditions
        self._values = values
        self._framework = framework
        self._kept: dict[str, frozenset[str] | None] = {}
        self._ignored: set[str] = set()

    def read_kept_names(self, component_type: str) -> frozenset[str] | None:
        """None keeps the type whole: it holds none of the keys."""
        if component_type not in self._kept:
            kept, left_out = _read_names_the_page_keeps(
                component_type, self._conditions, self._values, self._framework
            )
            self._kept[component_type] = kept
            self._ignored |= left_out
        return self._kept[component_type]

    def list_ignored_keys(self) -> tuple[str, ...]:
        """Call once the formula is worked out. Every key, where it read no component."""
        ignored = self._ignored if self._kept else {held.key for held in self._conditions}
        return tuple(sorted(ignored))


def _build_paged_expression(expression: Expression, page: _Page) -> Expression:
    read = dict.fromkeys(reference.component_type for reference in iterate_references(expression))
    for component_type in read:
        kept = page.read_kept_names(component_type)
        if kept is not None:
            expression = _build_with_filter(expression, component_type, _build_name_filter(kept))
    return expression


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
    return _build_with_filter(expression, component_type, _build_name_filter(names))


def _build_name_filter(names: frozenset[str]) -> Filter:
    return Filter(_NAME_KEY, tuple(sorted(names)), 0, FilterOperator.IN, end=0)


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


def _build_refusal(
    refusal: ConstraintSyntaxError | ConstraintCheckError | DivisionByZeroError,
) -> InvalidFormulaError:
    return InvalidFormulaError(
        (ConstraintProblem(0, "expression", refusal.message, refusal.position, refusal.end),)
    )


def _list_keys(query: ValueQuery) -> list[str]:
    return [key for key in query.group_by if key != TIME_KEY]


def _find_measure_call(expression: Expression, framework: Framework) -> Measure | None:
    """A built-in the framework declares over other values answers here too, because a
    caller reads its unit as it reads a measure's own."""
    if not isinstance(expression, Call) or expression.over is not None:
        return None
    measure = find_declared(framework, expression.function)
    if measure is None:
        return None
    arguments = expression.arguments
    if arguments and (len(arguments) > 1 or not isinstance(arguments[0], Selection)):
        return None
    return measure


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


def find_formula_unit(text: str, values: VersionValues, framework: str) -> str | None:
    """The unit a values query of ``text`` answers; None for a formula the language refuses.
    Reads no series."""
    try:
        expression, _ = _parse_checked(text, values)
    except InvalidFormulaError:
        return None
    return _find_unit(expression, values, framework)


def _find_query_unit(
    expression: Expression, query: ValueQuery, values: VersionValues, framework: str
) -> str | None:
    if query.aggregate is Aggregate.COUNT:
        return None
    if query.over_time is not None and _is_unit_changed(query.over_time, expression, values):
        return None
    return _find_unit(expression, values, framework)


def _is_unit_changed(reduction: str, reduced: Expression, values: VersionValues) -> bool:
    """Whether ``reduction`` over time answers ``reduced`` in another unit than its own."""
    changed = _UNIT_CHANGING_HOURS.get(reduction)
    if changed is None:
        return False
    try:
        return find_derived_hours(reduced, values, values.framework) == changed
    except ConstraintCheckError:
        # A condition, as in `mean(X > 0)`, is refused on its own and has no unit to keep.
        return True


def _find_unit(expression: Expression, values: VersionValues, framework: str) -> str | None:
    measure = _find_measure_call(expression, values.framework)
    if measure is not None:
        return measure.unit
    if isinstance(expression, Negation):
        return _find_unit(expression.operand, values, framework)
    if isinstance(expression, Call) and expression.function in _UNIT_KEEPING:
        argument = expression.arguments[0]
        if expression.over != COMPONENTS and _is_unit_changed(
            expression.function, argument, values
        ):
            return None
        return _find_unit(argument, values, framework)
    if not isinstance(expression, Quantity):
        return None
    parameter = _find_parameter(_find_owner(expression, values), expression.attribute, framework)
    return None if parameter is None else parameter.unit
