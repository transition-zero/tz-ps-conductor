from __future__ import annotations

from collections.abc import Sequence

from tz_ps_models import ConstraintCheck, CustomConstraint

from tz_ps_http import schemas


def build_constraint_check_body(
    sent: Sequence[CustomConstraint], check: ConstraintCheck
) -> schemas.ConstraintCheck:
    return schemas.ConstraintCheck(
        constraints=[
            _build_checked_constraint(index, constraint.name, check)
            for index, constraint in enumerate(sent)
        ]
    )


def _build_checked_constraint(
    index: int, name: str, check: ConstraintCheck
) -> schemas.CheckedConstraint:
    return schemas.CheckedConstraint(
        name=name,
        problems=[
            schemas.ConstraintCheckProblem(
                severity=problem.severity,
                message=problem.message,
                position=problem.position,
                end=problem.end,
            )
            for problem in check.problems
            if problem.index == index
        ],
        quantities=[
            schemas.QuantityMatchCount(
                quantity=count.quantity,
                position=count.position,
                variables=count.variables,
                constants=count.constants,
            )
            for count in check.quantities
            if count.index == index
        ],
    )
