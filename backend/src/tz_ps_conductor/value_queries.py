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
    find_built_in,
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
    NetworkRecord,
    NetworkStatus,
    OverTime,
    ReducedTime,
    RunValuesQuery,
    TimeWindow,
    ValueQuery,
    ValueType,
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
    selection = _find_selection(expression)
    measure = _find_plain_measure(expression, query, selection, record)
    if measure is not None:
        groups, component_types = _read_measure_groups(measure, selection, values, query, record)
        varies_over_time = measure.is_over_time
    else:
        validate_cell_count(_calculate_cell_count(expression, values, record))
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


def _find_plain_measure(
    expression: Expression, query: ValueQuery, selection: Selection | None, record: NetworkRecord
) -> Measure | None:
    """The measure a formula of one measure call reads, which storage groups, unless storage
    would answer otherwise than the engine. Storage sums a group's rows before a sign split,
    reads a branch's ``bus`` at each port, and reads a yes/no attribute as null."""
    if query.aggregate is not Aggregate.SUM or query.split_by_sign or _BUS_KEY in query.group_by:
        return None
    measure = _find_measure_call(expression)
    if measure is None or not measure.is_per_component:
        return None
    types = (
        _list_component_types(measure, record) if selection is None else (selection.component_type,)
    )
    if any(_is_yes_no(key, types, record.framework_name) for key in _list_keys(query)):
        return None
    return measure


def _is_yes_no(key: str, component_types: Sequence[str], framework: str) -> bool:
    found = get_framework_or_fallback(framework)
    for component_type in component_types:
        declared = found.find_component_type(component_type)
        parameter = None if declared is None else declared.find_parameter_type(key)
        if parameter is not None and parameter.value_type is ValueType.BOOL:
            return True
    return False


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
    by_step = measure.is_over_time and (
        TIME_KEY in query.group_by or query.time != TimeWindow() or query.over_time is OverTime.MEAN
    )
    if by_step and COMPONENT_KEY in keys:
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
    types = tuple(sorted({str(row.group[0]) for row in rows}))
    for key in keys:
        _validate_key(key, types, values)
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
    key_values = {
        key: tuple(row.group[column] for row in rows) for column, key in enumerate(keys, start=1)
    }
    groups = build_grouped_values(cells, key_values, query)
    if measure.is_over_time and not by_step:
        groups = groups._replace(time=ReducedTime(0, timestep_count, OverTime.SUM, None))
    return groups, types


def _calculate_cell_count(
    expression: Expression, values: VersionValues, record: NetworkRecord
) -> int:
    """Matched components × time steps, summed over the grids the formula reads. A measure
    with no selection counts every component it covers."""
    steps = len(record.timesteps)
    total = 0
    by_selection: dict[int, int] = {}
    for call in iterate_calls(expression):
        measure = find_measure(call.function) or find_built_in(call.function)
        if measure is None or not measure.is_per_component:
            continue
        if measure.grids_read is not None:
            width = steps * measure.grids_read
        else:
            width = steps if measure.is_over_time else 1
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
