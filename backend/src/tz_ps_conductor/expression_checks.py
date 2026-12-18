"""A network's custom constraints and derived values, checked through the framework's
lookup and the one shared check in ``tz_ps_expressions``.

A framework that registers no lookup, and one this deployment does not register at all,
are checked against the shared grammar alone.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

import tz_ps_expressions
from tz_ps_expressions import (
    ValueSource,
    find_attribute_facts,
    parse_derived_value,
    read_formula_labels,
)
from tz_ps_models import (
    ConstraintCheck,
    ConstraintCheckError,
    ConstraintProblem,
    ConstraintsNotSupportedError,
    CustomConstraint,
    DerivedValue,
    Framework,
    InvalidConstraintsError,
    InvalidDerivedValuesError,
    NetworkFileWarning,
    NetworkModel,
    ProblemSeverity,
    QuantityMatchCount,
)
from tz_ps_models.expressions import (
    AttributeKind,
    ConstraintLookup,
    Quantity,
    Reference,
)

logger = logging.getLogger(__name__)

_CONSTRAINTS_LOCATION = "constraints"
_DERIVED_VALUES_LOCATION = "derived_values"

# The one run-level function a solve gives; total_timestep_weight() reads the time axis.
_OBJECTIVE = "objective"


def validate_constraints(model: NetworkModel) -> None:
    """Raise InvalidConstraintsError listing every error the check finds, warnings left
    out, or ConstraintsNotSupportedError when the framework takes none."""
    if not model.constraints:
        return
    errors = _list_errors(list_constraint_problems(model, model.constraints))
    if errors:
        raise InvalidConstraintsError(errors)


def validate_derived_values(model: NetworkModel) -> None:
    """Raise InvalidDerivedValuesError listing every error the check finds, warnings left
    out."""
    errors = _list_errors(list_derived_value_problems(model, model.derived_values))
    if errors:
        raise InvalidDerivedValuesError(errors)


def build_constraint_check(
    model: NetworkModel, constraints: Sequence[CustomConstraint]
) -> ConstraintCheck:
    """Every problem of ``constraints`` on ``model``, warnings included, and how many
    components each quantity matches, raising nothing for a problem. Raises
    ConstraintsNotSupportedError as ``validate_constraints`` does."""
    problems = list_constraint_problems(model, constraints)
    return ConstraintCheck(
        problems=tuple(problems), quantities=tuple(_list_match_counts(model, constraints))
    )


def list_constraint_problems(
    model: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[ConstraintProblem]:
    """Every problem of ``constraints`` on ``model``, warnings included, raising nothing
    for a problem."""
    if not constraints:
        return []
    lookup = _find_constraint_lookup(model)
    if lookup is None:
        return tz_ps_expressions.list_syntax_problems(constraints)
    return tz_ps_expressions.list_constraint_problems(constraints, lookup, model.framework)


def list_derived_value_problems(
    model: NetworkModel, derived_values: Sequence[DerivedValue]
) -> list[ConstraintProblem]:
    """Every problem of ``derived_values`` on ``model``, warnings included, raising nothing
    for a problem. A message names the framework as it registers itself, not as the network
    spells it."""
    if not derived_values:
        return []
    if not Framework.is_registered(model.framework_name):
        return tz_ps_expressions.list_derived_syntax_problems(derived_values, None)
    framework = model.framework
    lookup = framework.find_value_lookup(model)
    if lookup is None:
        return tz_ps_expressions.list_derived_syntax_problems(derived_values, framework)
    problems = tz_ps_expressions.list_derived_value_problems(derived_values, lookup, framework)
    return [*problems, *_list_label_problems(model, derived_values, problems)]


def _list_label_problems(
    model: NetworkModel,
    derived_values: Sequence[DerivedValue],
    found: Sequence[ConstraintProblem],
) -> list[ConstraintProblem]:
    """The refusal a calculation makes of a formula that names two labels of one dimension,
    for each formula with no error of its own, so a save keeps no formula that every read
    refuses."""
    labels = {
        dimension.name: frozenset(label.key for label in dimension.labels)
        for dimension in model.dimensions
    }
    refused = {problem.index for problem in _list_errors(found)}
    problems: list[ConstraintProblem] = []
    for index, held in enumerate(derived_values):
        if not labels or index in refused:
            continue
        try:
            read_formula_labels(parse_derived_value(held.expression), labels, {})
        except ConstraintCheckError as refusal:
            problems.append(
                ConstraintProblem(index, held.name, refusal.message, refusal.position, refusal.end)
            )
    return problems


def validate_expression_names(
    expression: tz_ps_expressions.Expression, model: NetworkModel
) -> None:
    """Raise ConstraintCheckError for the first error the framework's check finds in
    ``expression`` on ``model``, warnings left out, so that a calculation refuses what
    ``list_derived_value_problems`` refuses in the editor.

    Only the network decides some of these, such as a Calliope input held for each label,
    which the evaluator would otherwise read as its registry default.
    """
    if not Framework.is_registered(model.framework_name):
        return
    framework = model.framework
    lookup = framework.find_value_lookup(model)
    if lookup is None:
        return
    problems = tz_ps_expressions.list_derived_form_problems(expression, lookup, framework)
    errors = [problem for problem in problems if problem.severity is ProblemSeverity.ERROR]
    if errors:
        raise ConstraintCheckError(errors[0].message, errors[0].position, errors[0].end)


def has_result_reference(
    expression: tz_ps_expressions.Expression, source: ValueSource, framework: Framework
) -> bool:
    """Whether the expression reads something only a successful solve gives: a measure, the
    objective, or an attribute the solve sets. A capacity such as ``Generator.p_nom`` is a
    variable, and after a solve it reads the capacity the solve chose."""
    parts = list_expanded_parts(expression, framework)
    calls = (call for part in parts for call in tz_ps_expressions.iterate_calls(part))
    if any(is_result_function(call.function, framework) for call in calls):
        return True
    references = (
        reference for part in parts for reference in tz_ps_expressions.iterate_references(part)
    )
    return any(_is_result_attribute(reference, source) for reference in references)


def list_expanded_parts(
    expression: tz_ps_expressions.Expression, framework: Framework
) -> list[tz_ps_expressions.Expression]:
    """The expression and the formula of each built-in it reaches, which a built-in is
    read through rather than being a result itself."""
    expansions = tz_ps_expressions.iterate_built_in_expansions(expression, framework)
    return [expression, *(expansion for _, expansion in expansions)]


def is_result_function(function: str, framework: Framework) -> bool:
    """A stored measure, or ``objective()``."""
    if function == _OBJECTIVE:
        return True
    return tz_ps_expressions.is_measure(framework, function)


def _is_result_attribute(reference: Reference, source: ValueSource) -> bool:
    """A selection with no attribute is a measure's argument, which the call check catches.
    An attribute the framework does not hold is not a result either, so that a misspelt name
    is refused as a name and not reported as needing a solve."""
    if not isinstance(reference, Quantity):
        return False
    facts = find_attribute_facts(reference, source)
    return facts is not None and facts.kind is not AttributeKind.INPUT


def remove_refused_constraints(model: NetworkModel) -> None:
    """Take out each constraint the check refuses on ``model``, after logging every problem
    it finds, as a file import reports what it could not carry over. A constraint with only
    warnings is kept and reported.

    Raises ConstraintsNotSupportedError for a framework that takes no constraints, which
    no file reader fills.
    """
    if not model.constraints:
        return
    problems = list_constraint_problems(model, model.constraints)
    for problem in problems:
        _log_problem(problem, _CONSTRAINTS_LOCATION)
    refused = {problem.index for problem in _list_errors(problems)}
    model.constraints = tuple(
        constraint for index, constraint in enumerate(model.constraints) if index not in refused
    )


def remove_refused_derived_values(model: NetworkModel) -> None:
    """Take out each derived value the check refuses on ``model``, after logging every
    problem it finds, as ``remove_refused_constraints`` does for a constraint.

    A file can hold an expression this deployment refuses, and a kept one would raise
    InvalidDerivedValuesError on every later save and solve of the network.
    """
    if not model.derived_values:
        return
    problems = list_derived_value_problems(model, model.derived_values)
    for problem in problems:
        _log_problem(problem, _DERIVED_VALUES_LOCATION)
    refused = {problem.index for problem in _list_errors(problems)}
    model.derived_values = tuple(
        value for index, value in enumerate(model.derived_values) if index not in refused
    )


def _list_match_counts(
    model: NetworkModel, constraints: Sequence[CustomConstraint]
) -> list[QuantityMatchCount]:
    lookup = None if not constraints else _find_constraint_lookup(model)
    if lookup is None:
        return []
    return tz_ps_expressions.list_quantity_match_counts(constraints, lookup, model.framework)


def _find_constraint_lookup(model: NetworkModel) -> ConstraintLookup | None:
    """Raises ConstraintsNotSupportedError for a registered framework that takes no
    constraints, which is the refusal a save makes."""
    if not Framework.is_registered(model.framework_name):
        return None
    framework = model.framework
    if not framework.supports_constraints:
        raise ConstraintsNotSupportedError(framework.name)
    return framework.find_constraint_lookup(model)


def _list_errors(problems: Sequence[ConstraintProblem]) -> list[ConstraintProblem]:
    return [problem for problem in problems if problem.severity is ProblemSeverity.ERROR]


def _log_problem(problem: ConstraintProblem, location: str) -> None:
    where = "" if problem.position is None else f" (at position {problem.position})"
    prefix = "Left out: " if problem.severity is ProblemSeverity.ERROR else ""
    logger.warning(
        "%s",
        f"{prefix}{problem.message}{where}",
        extra=NetworkFileWarning.build_log_extra(location, problem.name, "expression"),
    )
