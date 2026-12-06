"""What an expression reads apart from the version's own document: the series a version
keeps beside it, and the measures a run wrote. A value source that holds the document
alone can answer neither, so a caller asks these before it reads."""

from __future__ import annotations

from itertools import chain

from tz_ps_models.expressions import Quantity
from tz_ps_models.framework import Framework

from tz_ps_expressions._checks import (
    find_declared,
    is_measure,
    iterate_built_in_expansions,
    iterate_formula_references,
)
from tz_ps_expressions._tree import Expression, iterate_calls, iterate_references
from tz_ps_expressions.value_source import ValueSource, find_attribute_facts


def has_a_series_read(expression: Expression, source: ValueSource) -> bool:
    """Whether any quantity it reads varies over time, which a version keeps apart from
    its document once the series is long enough. A quantity the formula of a built-in
    names counts: ``curtailment`` reads ``p_max_pu`` and ``p``, which no caller sees in
    the expression itself."""
    written = iterate_references(expression)
    through_a_formula = (
        reference for _, reference in iterate_formula_references(expression, source.framework)
    )
    return any(
        isinstance(reference, Quantity) and is_over_time(reference, source)
        for reference in chain(written, through_a_formula)
    )


def has_a_measure_read(expression: Expression, framework: Framework) -> bool:
    """Whether it calls a measure or a built-in. A built-in that works its answer out from
    the version's own series, as ``curtailment`` does, is counted too: a caller that cannot
    read a run's values then stores no number for it, which the filling job answers later.
    Counting it the other way would store a number worked out from a measure that read
    nothing."""
    return any(
        find_declared(framework, call.function) is not None for call in iterate_calls(expression)
    )


def list_measure_reads(expression: Expression, framework: Framework) -> frozenset[str]:
    """Each measure it reads by name, through the formula of a built-in as well as through
    a call written in the expression. A built-in's own name is left out: a solver records
    the measures it computed, never the built-ins an engine works out from them, so a set
    holding one would refuse a figure whose measures the run did compute."""
    expanded = (
        call
        for _, expansion in iterate_built_in_expansions(expression, framework)
        for call in iterate_calls(expansion)
    )
    return frozenset(
        call.function
        for call in chain(iterate_calls(expression), expanded)
        if is_measure(framework, call.function)
    )


def is_over_time(quantity: Quantity, source: ValueSource) -> bool:
    """Whether the attribute the quantity names holds one value for each timestep."""
    facts = find_attribute_facts(quantity, source)
    return facts is not None and facts.is_over_time


__all__ = ["has_a_measure_read", "has_a_series_read", "is_over_time", "list_measure_reads"]
