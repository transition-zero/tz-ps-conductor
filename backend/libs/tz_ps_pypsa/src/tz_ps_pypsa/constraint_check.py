from __future__ import annotations

from collections.abc import Sequence

from tz_ps_expressions import (
    ConstraintSyntaxError,
    Quantity,
    iterate_references,
    parse_constraint,
    parse_derived_value,
)
from tz_ps_models import (
    ConstraintProblem,
    CustomConstraint,
    DerivedValue,
    NetworkModel,
    ProblemSeverity,
    QuantityMatchCount,
)

from tz_ps_pypsa.constraint_forms import (
    NetworkLookup,
    calculate_match_counts,
    list_derived_form_problems,
    list_form_problems,
)


def list_constraint_problems(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(
                    index, constraint.name, refusal.message, refusal.position, refusal.end
                )
            )
            continue
        problems += [
            ConstraintProblem(index, constraint.name, message, position, end, severity)
            for message, position, end, severity in list_form_problems(network, parsed)
        ]
    return problems


def list_derived_problems(
    network: NetworkModel, derived_values: Sequence[DerivedValue]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, held in enumerate(derived_values):
        try:
            expression = parse_derived_value(held.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(index, held.name, refusal.message, refusal.position, refusal.end)
            )
            continue
        problems += [
            ConstraintProblem(index, held.name, message, position, end, severity)
            for message, position, end, severity in list_derived_form_problems(network, expression)
        ]
    return problems


def list_quantity_match_counts(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[QuantityMatchCount]:
    """Nothing for a constraint with an error, since what it names may not resolve."""
    counts: list[QuantityMatchCount] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError:
            continue
        if any(
            severity is ProblemSeverity.ERROR
            for *_, severity in list_form_problems(network, parsed)
        ):
            continue
        lookup = NetworkLookup(network)
        counts += [
            QuantityMatchCount(
                index,
                constraint.name,
                found.name,
                found.position,
                *calculate_match_counts(lookup, found),
            )
            for found in iterate_references(parsed)
            if isinstance(found, Quantity)
        ]
    return counts
