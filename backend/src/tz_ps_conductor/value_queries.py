"""What ``Project.read_grouped_values`` reads of one version for a formula: its cells, the
key values of their rows, and the plain-measure path that leaves the grouping to storage."""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import AbstractContextManager

import numpy as np
from tz_ps_expressions import (
    Call,
    ConstraintCheckError,
    ConstraintSyntaxError,
    DivisionByZeroError,
    Expression,
    Measure,
    build_derived_shape,
    calculate_derived_value,
    find_measure,
    iterate_calls,
    iterate_references,
    parse_derived_value,
)
from tz_ps_expressions.measures import CURRENCY
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    TIME_KEY,
    Aggregate,
    ConstraintProblem,
    NetworkDocument,
    NetworkStatus,
    OverTime,
    ReducedTime,
    RunValuesQuery,
    TimeWindow,
    ValueQuery,
)
from tz_ps_models.expressions import Cells, Quantity, Selection, Weighting
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.grouped_values import GroupedValues
from tz_ps_models.snapshot_weightings import OBJECTIVE_WEIGHTING

from tz_ps_conductor.derived_value_results import VersionValues
from tz_ps_conductor.errors import (
    InvalidFormulaError,
    InvalidValueQueryError,
    NetworkNotSolvedError,
)
from tz_ps_conductor.expression_checks import has_result_reference
from tz_ps_conductor.grouped_values import (
    Groups,
    build_grouped_values,
    validate_cell_count,
    validate_value_query,
)

_BUS_KEY = "bus"


def read_grouped_values(
    stored: NetworkDocument,
    values: VersionValues,
    query: ValueQuery,
    evaluation_lock: AbstractContextManager[object],
) -> GroupedValues:
    """Raises InvalidFormulaError for a formula the language refuses,
    NetworkNotSolvedError for one that reads a result the version does not hold,
    InvalidValueQueryError and QueryTooLargeError."""
    validate_value_query(query)
    record = stored.record
    framework = record.framework_name
    expression = _parse_checked(query.expression, values, framework)
    reads_result = has_result_reference(expression, values)
    if reads_result and record.version.status is not NetworkStatus.SUCCEEDED:
        raise NetworkNotSolvedError(
            record.key.project,
            record.key.name,
            record.version.status.value,
            remedy=f"The formula {query.expression!r} reads a result, so solve the network first.",
        )
    measure = _find_plain_measure(expression, query)
    timestep_count = len(record.timesteps)
    if measure is not None:
        selection = _find_selection(expression)
        groups, component_types = _read_measure_groups(
            measure, selection, values, query, timestep_count
        )
        varies_over_time = measure.is_over_time
    else:
        validate_cell_count(_calculate_cell_count(expression, values, timestep_count))
        # The grouping too: the lock bounds how many grids the process holds at once.
        with evaluation_lock:
            cells = _calculate_cells(expression, values, framework)
            keys = {key: _build_key_values(key, cells, values) for key in _list_keys(query)}
            groups = build_grouped_values(cells, keys, query)
        component_types = tuple(sorted(set(cells.component_types)))
        varies_over_time = cells.has_time
    return GroupedValues(
        version_id=record.version.version_id,
        results_run_id=record.version.authoring_run_id if reads_result else None,
        expression=query.expression,
        unit=_find_unit(expression, values, framework),
        varies_over_time=varies_over_time,
        component_types=component_types,
        aggregate=query.aggregate,
        time=groups.time,
        keys=groups.keys,
        series=groups.series,
    )


def _parse_checked(text: str, values: VersionValues, framework: str) -> Expression:
    try:
        expression = parse_derived_value(text)
        build_derived_shape(expression, values, framework)
    except (ConstraintSyntaxError, ConstraintCheckError) as refusal:
        raise _build_refusal(refusal) from refusal
    return expression


def _calculate_cells(expression: Expression, values: VersionValues, framework: str) -> Cells:
    try:
        return calculate_derived_value(expression, values, framework)
    except DivisionByZeroError as refusal:
        raise _build_refusal(refusal) from refusal


def _build_refusal(
    refusal: ConstraintSyntaxError | ConstraintCheckError | DivisionByZeroError,
) -> InvalidFormulaError:
    return InvalidFormulaError(
        [ConstraintProblem(0, "expression", refusal.message, refusal.position, refusal.end)]
    )


def _list_keys(query: ValueQuery) -> list[str]:
    return [key for key in query.group_by if key != TIME_KEY]


def _find_plain_measure(expression: Expression, query: ValueQuery) -> Measure | None:
    """The measure a formula of one measure call reads, which storage groups, unless a key
    is ``bus``: storage reads a branch's rows at each port's bus, and the engine reads the
    component's own ``bus``."""
    if query.aggregate is not Aggregate.SUM or _BUS_KEY in query.group_by:
        return None
    measure = _find_measure_call(expression)
    if measure is None or not measure.is_per_component:
        return None
    return measure


def _find_measure_call(expression: Expression) -> Measure | None:
    if not isinstance(expression, Call) or expression.over is not None:
        return None
    measure = find_measure(expression.function)
    if measure is None:
        return None
    arguments = expression.arguments
    if arguments and (len(arguments) > 1 or not isinstance(arguments[0], Selection)):
        return None
    return measure


def _find_selection(expression: Expression) -> Selection | None:
    assert isinstance(expression, Call)
    argument = next(iter(expression.arguments), None)
    assert argument is None or isinstance(argument, Selection)
    return argument


def _read_measure_groups(
    measure: Measure,
    selection: Selection | None,
    values: VersionValues,
    query: ValueQuery,
    timestep_count: int,
) -> tuple[Groups, tuple[str, ...]]:
    keys = _list_keys(query)
    filters: dict[str, frozenset[str]] = {}
    types: tuple[str, ...] = ()
    if selection is not None:
        types = (selection.component_type,)
        filters = {
            COMPONENT_TYPE_KEY: frozenset(types),
            COMPONENT_KEY: frozenset(values.list_matches(selection)),
        }
        for key in keys:
            _validate_key(key, types, values)
    by_step = measure.is_over_time and (
        TIME_KEY in query.group_by or query.time != TimeWindow() or query.over_time is OverTime.MEAN
    )
    table = values.read_run_values(
        RunValuesQuery(
            names=frozenset({measure.name}),
            filters=filters,
            group_by=tuple(keys),
            is_over_time=by_step,
        )
    )
    rows = table.groups
    if by_step:
        grid = np.asarray(
            [[np.nan if value is None else value for value in row.values or ()] for row in rows],
            dtype=np.float64,
        ).reshape(len(rows), timestep_count)
    else:
        grid = np.asarray([[row.total] for row in rows], dtype=np.float64).reshape(len(rows), 1)
    weighting = OBJECTIVE_WEIGHTING if measure.unit == CURRENCY else values.energy_weighting_name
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
    key_values = {key: tuple(row.group[column] for row in rows) for column, key in enumerate(keys)}
    groups = build_grouped_values(cells, key_values, query)
    if measure.is_over_time and not by_step:
        groups = groups._replace(time=ReducedTime(0, timestep_count, OverTime.SUM, None))
    if not types:
        types = tuple(sorted(measure.component_types or ()))
    return groups, types


def _calculate_cell_count(
    expression: Expression, values: VersionValues, timestep_count: int
) -> int:
    """Matched components × time steps, summed over the references the formula reads; a
    measure's selection counts as its measure varies."""
    measured = {
        id(argument): measure.is_over_time
        for call in iterate_calls(expression)
        if (measure := find_measure(call.function)) is not None
        for argument in call.arguments
    }
    total = 0
    for reference in iterate_references(expression):
        if isinstance(reference, Quantity):
            varies = _is_over_time(reference, values)
        else:
            varies = measured.get(id(reference), True)
        total += len(values.list_matches(reference)) * (timestep_count if varies else 1)
    return total


def _is_over_time(quantity: Quantity, values: VersionValues) -> bool:
    owner = _find_owner(quantity, values)
    facts = values.find_attribute(owner, quantity.attribute)
    return facts is not None and facts.is_over_time


def _find_owner(quantity: Quantity, values: VersionValues) -> str:
    if quantity.step is None:
        return quantity.component_type
    facts = values.find_attribute(quantity.component_type, quantity.step)
    if facts is None or facts.references is None:
        return quantity.component_type
    return facts.references


def _build_key_values(key: str, cells: Cells, values: VersionValues) -> tuple[str | None, ...]:
    if cells.components is None:
        raise InvalidValueQueryError("group_by", "the formula has no components to group")
    if key == COMPONENT_KEY:
        return cells.components
    if key == COMPONENT_TYPE_KEY:
        return cells.component_types
    types = tuple(dict.fromkeys(cells.component_types))
    _validate_key(key, types, values)
    held: list[str | None] = [None] * len(cells.components)
    for component_type in types:
        rows = [row for row, kind in enumerate(cells.component_types) if kind == component_type]
        names = [cells.components[row] for row in rows]
        for row, value in zip(
            rows, values.read_references(component_type, key, names), strict=True
        ):
            held[row] = value
    return tuple(held)


def _validate_key(key: str, component_types: Sequence[str], values: VersionValues) -> None:
    if key in (COMPONENT_KEY, COMPONENT_TYPE_KEY):
        return
    for component_type in component_types:
        facts = values.find_attribute(component_type, key)
        if facts is None or facts.is_over_time:
            raise InvalidValueQueryError(
                "group_by", f"{component_type} components hold no {key!r} as one value"
            )


def _find_unit(expression: Expression, values: VersionValues, framework: str) -> str | None:
    measure = _find_measure_call(expression)
    if measure is not None:
        return measure.get_unit(framework)
    if not isinstance(expression, Quantity):
        return None
    component_type = get_framework_or_fallback(framework).find_component_type(
        _find_owner(expression, values)
    )
    if component_type is None:
        return None
    parameter = component_type.find_parameter_type(expression.attribute)
    return None if parameter is None else parameter.unit
