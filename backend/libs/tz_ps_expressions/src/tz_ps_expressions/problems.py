"""The one check of a written expression, for a custom constraint and for a derived value.

It parses the text, walks the parsed tree, asks the framework's lookup about each reference
it holds, runs the shared shape check, and builds each problem. A framework supplies only
answers about one reference at a time, through ``ReferenceRules``.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace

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
from tz_ps_models.snapshot_windows import (
    PeriodSpans,
    UnreadableLabel,
    build_period_spans,
    find_step_hours,
)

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
    RollingWindow,
    build_window_text,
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
    return [
        *_list_period_problems(parsed, lookup),
        *_list_rolling_problems(parsed, lookup),
        *_list_matched_problems(held, lookup),
    ]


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
    periods, and otherwise a warning for a cut period. At the first sum or count over a
    calendar window: a warning for the weightings, which only those two multiply by."""
    windowed = [held for held in iterate_calls(parsed) if isinstance(held.window, Period)]
    if not windowed:
        return []
    axis = lookup.find_time_axis()
    if axis is None:
        return []
    call, period = windowed[0], windowed[0].window
    assert isinstance(period, Period)
    assert call.over_position is not None and call.over_end is not None
    if not axis.labels:
        message = f"`over={period}` needs a date for each timestep, and the network has none."
        return [ExpressionProblem(message, call.over_position, call.over_end)]
    lone_step_hours = axis.weightings[0] if len(axis.labels) == 1 else 0.0
    read = build_period_spans(axis.labels, period, lone_step_hours=lone_step_hours)
    if isinstance(read, UnreadableLabel):
        message = _build_label_message(period, read)
        return [ExpressionProblem(message, call.over_position, call.over_end)]
    periods = _WeighedPeriods.build(axis, read)
    found = [(call, _build_cut_message(period, axis, periods))]
    weighted = next((held for held in windowed if held.function in _WEIGHTED_BY_PERIOD), None)
    if weighted is not None:
        found.append((weighted, _build_weighting_message(period, periods)))
    return [
        ExpressionProblem(message, at.over_position or 0, at.over_end or 0, ProblemSeverity.WARNING)
        for at, message in found
        if message is not None
    ]


_WEIGHTED_BY_PERIOD = frozenset({"sum", "count"})


def _list_rolling_problems(
    parsed: ParsedConstraint, lookup: ConstraintLookup
) -> list[ExpressionProblem]:
    """An error at the first rolling window that holds more timesteps than the network has,
    which would have no whole window and so no row."""
    rolling = [held for held in iterate_calls(parsed) if isinstance(held.window, RollingWindow)]
    if not rolling:
        return []
    axis = lookup.find_time_axis()
    if axis is None:
        return []
    count = len(axis.labels)
    for call in rolling:
        assert isinstance(call.window, RollingWindow)
        assert call.over_position is not None and call.over_end is not None
        if call.window.size > count:
            step_hours = find_step_hours(axis.labels)
            message = (
                f"`over={build_window_text(call.window)}` needs "
                f"{_build_length(call.window.size, step_hours)}, and the network has "
                f"{'none' if count == 0 else _build_length(count, step_hours, is_named=False)}."
            )
            return [ExpressionProblem(message, call.over_position, call.over_end)]
    return []


def _build_length(count: int, step_hours: float | None, *, is_named: bool = True) -> str:
    """``24 timesteps (72 hours)``, with the hours only where the labels give them."""
    timesteps = f"{count:,}"
    if is_named:
        timesteps += " timestep" if count == 1 else " timesteps"
    if step_hours is None:
        return timesteps
    hours = f"{count * step_hours:,.2f}".rstrip("0").rstrip(".")
    return f"{timesteps} ({hours} {'hour' if hours == '1' else 'hours'})"


@dataclass(frozen=True)
class _WeighedPeriod:
    length: float
    weighted: float
    largest: float
    """The largest weighting in the period, which is how far its weighted hours can be
    from its length when a timestep crosses its boundary."""


@dataclass(frozen=True)
class _WeighedPeriods:
    """A first or last period is cut where a timestep one step further out would fall in
    it, and its weighted hours fall short of its length by more than ``largest``. The
    shortfall tells a cut period from one that a few timesteps stand for."""

    complete: tuple[_WeighedPeriod, ...]
    whole: tuple[_WeighedPeriod, ...]
    """Those of ``complete`` that no end of the axis falls in. An end period that is not
    cut may be short by its ``largest``, and a total allows only one ``largest``."""
    is_cut_at_start: bool
    is_cut_at_end: bool
    is_one_period: bool

    @classmethod
    def build(cls, axis: TimeAxis, read: PeriodSpans) -> _WeighedPeriods:
        periods = [
            _WeighedPeriod(
                span.hours,
                sum(axis.weightings[span.first : span.first + span.count]),
                max(axis.weightings[span.first : span.first + span.count]),
            )
            for span in read.spans
        ]
        at_start = read.starts_part_way and _is_short(periods[0])
        at_end = read.ends_part_way and _is_short(periods[-1])
        complete = periods[int(at_start) : len(periods) - int(at_end)]
        whole = periods[int(read.starts_part_way) : len(periods) - int(read.ends_part_way)]
        return cls(tuple(complete), tuple(whole), at_start, at_end, len(periods) == 1)


def _is_short(period: _WeighedPeriod) -> bool:
    return period.length - period.weighted > period.largest


def _build_cut_message(period: Period, axis: TimeAxis, periods: _WeighedPeriods) -> str | None:
    start = f"starts part-way through, at `{axis.labels[0]}`"
    end = f"ends part-way through, at `{axis.labels[-1]}`"
    part = f"only part of a {period}"
    first, last = ("only", "only") if periods.is_one_period else ("first", "last")
    if periods.is_cut_at_start and periods.is_cut_at_end:
        if periods.is_one_period:
            return f"The only {period} {start}, and {end}, so its limit covers {part}."
        return f"The first {period} {start}, and the last {end}, so their limits cover {part}."
    if periods.is_cut_at_start:
        return f"The {first} {period} {start}, so its limit covers {part}."
    if periods.is_cut_at_end:
        return f"The {last} {period} {end}, so its limit covers {part}."
    return None


def _build_weighting_message(period: Period, periods: _WeighedPeriods) -> str | None:
    """One warning where the weightings of the complete periods do not add up to their
    lengths. A period is compared alone; where none differs alone, the totals of the whole
    periods are compared, and warn only where the message would not read as 1 period."""
    differing = [
        held for held in periods.complete if abs(held.weighted - held.length) > held.largest
    ]
    name = f"{period}s".capitalize()
    if differing:
        sums, lengths = _build_differing_ranges(
            [held.weighted for held in differing], [held.length for held in differing]
        )
        ratios = [held.weighted / held.length for held in differing]
        covered = _build_range(_build_ratio(min(ratios)), _build_ratio(max(ratios)))
        return (
            f"{name} sum {sums} weighted {_build_noun('hour', sums)}, not {lengths}, so the "
            f"limit covers about {covered} {_build_noun(period, covered)} of dispatch."
        )
    if not periods.whole:
        return None
    total = sum(held.weighted for held in periods.whole)
    length = sum(held.length for held in periods.whole)
    covered = _build_number(total / length)
    if abs(total - length) <= max(held.largest for held in periods.whole) or covered == "1":
        return None
    shown, shown_length = _build_differing_ranges([total], [length])
    return (
        f"{name} sum {shown} weighted {_build_noun('hour', shown)} in total, not "
        f"{shown_length}, so each limit covers about {covered} "
        f"{_build_noun(period, covered)} of dispatch."
    )


def _build_differing_ranges(sums: Sequence[float], lengths: Sequence[float]) -> tuple[str, str]:
    """Each as a range, with the figures that tell the two apart where both would read
    the same."""
    for figures in range(2, 7):
        shown, shown_lengths = (
            _build_range(_build_number(min(values), figures), _build_number(max(values), figures))
            for values in (sums, lengths)
        )
        if shown != shown_lengths:
            break
    return shown, shown_lengths


def _build_range(low: str, high: str) -> str:
    return low if low == high else f"{low} to {high}"


def _build_ratio(value: float) -> str:
    """A ratio that would read as 1 takes the figures that show how far from 1 it is."""
    for figures in range(2, 7):
        shown = _build_number(value, figures)
        if shown != "1" or value == 1:
            return shown
    return shown


def _build_number(value: float, figures: int = 2) -> str:
    """``figures`` significant figures, and no fewer than a whole number, never with an
    exponent."""
    rounded = float(f"{value:.{figures}g}")
    if abs(rounded) >= 100:
        decimals = max(0, figures - len(f"{abs(rounded):.0f}"))
        shown = f"{value:,.{decimals}f}"
        return shown.rstrip("0").rstrip(".") if decimals else shown
    return f"{rounded:.10f}".rstrip("0").rstrip(".")


def _build_noun(noun: str, shown: str) -> str:
    """Plural unless ``shown``, a number or a range of two, ends at 1."""
    return noun if shown.rsplit(" ", 1)[-1] == "1" else f"{noun}s"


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
