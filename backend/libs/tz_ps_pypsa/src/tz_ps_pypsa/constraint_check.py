from __future__ import annotations

from collections.abc import Sequence

from tz_ps_expressions import (
    ConstraintSyntaxError,
    Quantity,
    find_new_form_position,
    iterate_references,
    parse_constraint,
)
from tz_ps_models import (
    ConstraintProblem,
    CustomConstraint,
    NetworkModel,
    ProblemSeverity,
    QuantityMatchCount,
)

from tz_ps_pypsa.constraint_forms import (
    NetworkLookup,
    calculate_match_counts,
    list_form_problems,
)
from tz_ps_pypsa.constraints import list_linear_match_counts, list_linear_problems


def list_constraint_problems(
    network: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[ConstraintProblem]:
    problems: list[ConstraintProblem] = []
    for index, constraint in enumerate(constraints):
        try:
            parsed = parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(index, constraint.name, refusal.message, refusal.position)
            )
            continue
        findings = (
            list_linear_problems(network, parsed)
            if find_new_form_position(parsed) is None
            else list_form_problems(network, parsed)
        )
        problems += [
            ConstraintProblem(index, constraint.name, message, position, severity)
            for message, position, severity in findings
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
        if find_new_form_position(parsed) is None:
            rows = list_linear_match_counts(network, parsed)
        elif any(
            severity is ProblemSeverity.ERROR
            for _, _, severity in list_form_problems(network, parsed)
        ):
            rows = None
        else:
            lookup = NetworkLookup(network)
            rows = [
                (found.name, found.position, *calculate_match_counts(lookup, found))
                for found in iterate_references(parsed)
                if isinstance(found, Quantity)
            ]
        counts += [QuantityMatchCount(index, constraint.name, *row) for row in rows or ()]
    return counts
