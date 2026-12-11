"""The one check of a written expression, for a custom constraint and for a derived value.

It parses the text, walks the parsed tree, asks the framework's lookup about each reference
it holds, runs the shared shape check, and builds each problem. A framework supplies only
answers about one reference at a time, through ``ReferenceRules``.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import replace

from tz_ps_models import ConstraintCheckError, ConstraintSyntaxError, Framework
from tz_ps_models.constraints import ConstraintProblem, CustomConstraint, QuantityMatchCount
from tz_ps_models.derived_values import DerivedValue
from tz_ps_models.expressions import (
    ConstraintLookup,
    ExpressionProblem,
    Period,
    ProblemSeverity,
    Quantity,
    Reference,
    TimeAxis,
    ValueLookup,
)
from tz_ps_models.snapshot_windows import PeriodSpans, UnreadableLabel, build_period_spans

from tz_ps_expressions._checks import (
    build_constraint_shape,
    build_derived_shape,
    iterate_built_in_expansions,
    list_built_in_refusals,
    validate_derived_measures,
)
from tz_ps_expressions._parser import parse_constraint, parse_derived_value
from tz_ps_expressions._tree import (
    Call,
    Expression,
    ParsedConstraint,
    iterate_calls,
    iterate_references,
)


def list_constraint_problems(
    constraints: Sequence[CustomConstraint], lookup: ConstraintLookup, framework: Framework
) -> list[ConstraintProblem]:
    """Every problem of each constraint, warnings included, raising nothing for a problem."""
    problems: list[ConstraintProblem] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(_build_refusal(index, constraint.name, refusal))
            continue
        found = list_form_problems(parsed, lookup, framework)
        problems += _build_named(index, constraint.name, found)
    return problems


def list_derived_value_problems(
    derived_values: Sequence[DerivedValue], lookup: ValueLookup, framework: Framework
) -> list[ConstraintProblem]:
    """Every problem of each derived value on ``framework``, warnings included,
    raising nothing for a problem."""
    problems: list[ConstraintProblem] = []
    for index, held in enumerate(derived_values):
        try:
            expression = parse_derived_value(held.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(_build_refusal(index, held.name, refusal))
            continue
        found = list_derived_form_problems(expression, lookup, framework)
        problems += _build_named(index, held.name, found)
    return problems


def list_form_problems(
    parsed: ParsedConstraint, lookup: ConstraintLookup, framework: Framework
) -> list[ExpressionProblem]:
    """Errors in names and filters first; then the first kind or shape refusal; then what
    the network shows about its timesteps and about each reference."""
    held = list(iterate_references(parsed))
    errors = _list_reference_errors(held, lookup)
    if errors:
        return errors
    try:
        build_constraint_shape(parsed, lookup, framework)
    except ConstraintCheckError as refusal:
        return [ExpressionProblem(refusal.message, refusal.position, refusal.end)]
    return [*_list_period_problems(parsed, lookup), *_list_matched_problems(held, lookup)]


def list_derived_form_problems(
    expression: Expression, lookup: ValueLookup, framework: Framework
) -> list[ExpressionProblem]:
    """As ``list_form_problems``, by the rules of a derived value: it reads results and the
    measures and built-ins ``framework`` declares."""
    held = list(iterate_references(expression))
    errors = [
        *_list_reference_errors(held, lookup),
        *(
            ExpressionProblem(refusal.message, refusal.position, refusal.end)
            for refusal in list_built_in_refusals(expression, framework, lookup)
        ),
    ]
    if errors:
        return errors
    try:
        build_derived_shape(expression, lookup, framework)
    except ConstraintCheckError as refusal:
        return [ExpressionProblem(refusal.message, refusal.position, refusal.end)]
    if not lookup.has_network():
        return []
    # Each call's own expansions, so a selection reads only the components it names. Only
    # errors: a formula over several types warns of each type the network lacks.
    in_formulas = [
        (call, reference)
        for call, expansion in iterate_built_in_expansions(expression, framework)
        for reference in iterate_references(expansion)
    ]
    matched = _list_formula_problems(in_formulas, lookup.list_matched_reference_problems)
    return [
        *_list_matched_problems(held, lookup),
        *(problem for problem in matched if problem.severity is ProblemSeverity.ERROR),
    ]


def list_quantity_match_counts(
    constraints: Sequence[CustomConstraint], lookup: ConstraintLookup, framework: Framework
) -> list[QuantityMatchCount]:
    """How many components each quantity matches, in the order the quantities are written.
    Nothing for a constraint with an error, since what it names may not resolve."""
    counts: list[QuantityMatchCount] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError:
            continue
        if _holds_an_error(list_form_problems(parsed, lookup, framework)):
            continue
        counts += _list_counts(index, constraint.name, parsed, lookup)
    return counts


def list_syntax_problems(constraints: Sequence[CustomConstraint]) -> list[ConstraintProblem]:
    """What the shared grammar refuses, for a framework that offers no lookup."""
    problems = []
    for index, constraint in enumerate(constraints):
        try:
            parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(_build_refusal(index, constraint.name, refusal))
    return problems


def list_derived_syntax_problems(
    derived_values: Sequence[DerivedValue], framework: Framework | None
) -> list[ConstraintProblem]:
    """What the shared grammar refuses, and each measure ``framework`` does not declare,
    for a framework that offers no lookup. None checks the grammar alone, for a framework
    this host does not register, whose measures it cannot know."""
    problems = []
    for index, held in enumerate(derived_values):
        try:
            expression = parse_derived_value(held.expression)
            if framework is not None:
                validate_derived_measures(expression, framework)
        except (ConstraintSyntaxError, ConstraintCheckError) as refusal:
            problems.append(_build_refusal(index, held.name, refusal))
    return problems


def _list_reference_errors(
    references: Sequence[Reference], lookup: ConstraintLookup | ValueLookup
) -> list[ExpressionProblem]:
    return [problem for found in references for problem in lookup.list_reference_problems(found)]


def _list_period_problems(
    parsed: ParsedConstraint, lookup: ConstraintLookup
) -> list[ExpressionProblem]:
    """At the first calendar window: an error where the network's timesteps cannot give its
    periods, and otherwise a warning for a cut period and one for the weightings."""
    call = next((held for held in iterate_calls(parsed) if isinstance(held.window, Period)), None)
    if call is None or not isinstance(call.window, Period):
        return []
    axis = lookup.find_time_axis()
    if axis is None:
        return []
    assert call.over_position is not None and call.over_end is not None
    if not axis.labels:
        message = f"`over={call.window}` needs a date for each timestep, and the network has none."
        return [ExpressionProblem(message, call.over_position, call.over_end)]
    read = build_period_spans(axis.labels, call.window)
    if isinstance(read, UnreadableLabel):
        message = _build_label_message(call.window, read)
        return [ExpressionProblem(message, call.over_position, call.over_end)]
    messages = (
        _build_cut_message(call.window, axis, read),
        _build_weighting_message(call.window, axis, read),
    )
    return [
        ExpressionProblem(message, call.over_position, call.over_end, ProblemSeverity.WARNING)
        for message in messages
        if message is not None
    ]


def _build_cut_message(period: Period, axis: TimeAxis, read: PeriodSpans) -> str | None:
    start = f"starts part-way through, at `{axis.labels[0]}`"
    end = f"ends part-way through, at `{axis.labels[-1]}`"
    if read.is_cut_at_start and read.is_cut_at_end:
        return (
            f"The first {period} {start}, and the last {end}, so their limits cover only "
            f"part of a {period}."
        )
    if read.is_cut_at_start:
        return f"The first {period} {start}, so its limit covers only part of a {period}."
    if read.is_cut_at_end:
        return f"The last {period} {end}, so its limit covers only part of a {period}."
    return None


def _build_weighting_message(period: Period, axis: TimeAxis, read: PeriodSpans) -> str | None:
    """One warning where the weightings of the complete periods do not add up to their
    lengths. A period is compared alone, and allowed the largest weighting it holds, since
    a timestep can cross its boundary; where none differs alone, their totals are compared."""
    complete = read.spans[int(read.is_cut_at_start) : len(read.spans) - int(read.is_cut_at_end)]
    weighted = [sum(axis.weightings[span.first : span.first + span.count]) for span in complete]
    largest = [max(axis.weightings[span.first : span.first + span.count]) for span in complete]
    differing = [
        (hours, span.hours)
        for hours, span, allowed in zip(weighted, complete, largest, strict=True)
        if abs(hours - span.hours) > allowed
    ]
    name = f"{period}s".capitalize()
    if differing:
        sums = _build_range([hours for hours, _ in differing])
        lengths = _build_range([length for _, length in differing])
        covered = _build_range([hours / length for hours, length in differing])
        return (
            f"{name} sum {sums} weighted hours, not {lengths}, so the limit covers about "
            f"{covered} {period}s of dispatch."
        )
    total, length = sum(weighted), sum(span.hours for span in complete)
    if not complete or abs(total - length) <= max(largest):
        return None
    return (
        f"{name} sum {_build_number(total)} weighted hours in total, not "
        f"{_build_number(length)}, so each limit covers about {_build_number(total / length)} "
        f"{period}s of dispatch."
    )


def _build_range(values: Sequence[float]) -> str:
    low, high = _build_number(min(values)), _build_number(max(values))
    return low if low == high else f"{low} to {high}"


def _build_number(value: float) -> str:
    """Two significant figures below 100, and whole above."""
    return f"{value:,.0f}" if abs(value) >= 100 else f"{value:.2g}"


def _build_label_message(period: Period, unreadable: UnreadableLabel) -> str:
    if unreadable.is_out_of_order:
        return (
            f"`over={period}` needs the timesteps in order of time, and `{unreadable.label}` "
            "is earlier than the one before it."
        )
    return f"`over={period}` needs a date for each timestep, and `{unreadable.label}` is not one."


def _list_formula_problems(
    found: Sequence[tuple[Call, Reference]],
    list_problems: Callable[[Reference], list[ExpressionProblem]],
) -> list[ExpressionProblem]:
    """Each marked on the call written in the expression."""
    return [
        replace(problem, position=call.position, end=call.end)
        for call, reference in found
        for problem in list_problems(reference)
    ]


def _list_matched_problems(
    references: Sequence[Reference], lookup: ConstraintLookup | ValueLookup
) -> list[ExpressionProblem]:
    if not lookup.has_network():
        return []
    return [
        problem for found in references for problem in lookup.list_matched_reference_problems(found)
    ]


def _list_counts(
    index: int, name: str, parsed: ParsedConstraint, lookup: ConstraintLookup
) -> list[QuantityMatchCount]:
    return [
        _build_match_count(index, name, found, lookup)
        for found in iterate_references(parsed)
        if isinstance(found, Quantity)
    ]


def _build_match_count(
    index: int, name: str, quantity: Quantity, lookup: ConstraintLookup
) -> QuantityMatchCount:
    count = lookup.calculate_match_count(quantity)
    return QuantityMatchCount(
        index, name, quantity.name, quantity.position, count.variables, count.constants
    )


def _build_named(
    index: int, name: str, problems: Sequence[ExpressionProblem]
) -> list[ConstraintProblem]:
    return [
        ConstraintProblem(index, name, found.message, found.position, found.end, found.severity)
        for found in problems
    ]


def _build_refusal(
    index: int, name: str, refusal: ConstraintSyntaxError | ConstraintCheckError
) -> ConstraintProblem:
    return ConstraintProblem(index, name, refusal.message, refusal.position, refusal.end)


def _holds_an_error(problems: Sequence[ExpressionProblem]) -> bool:
    return any(problem.severity is ProblemSeverity.ERROR for problem in problems)
