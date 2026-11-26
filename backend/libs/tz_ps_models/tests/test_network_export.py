from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ExportFailureReason, ExportOutcome, ObjectKey
from tz_ps_models.network_export import (
    build_undated_timesteps_problem,
    build_unresolved_constraint_problem,
)

_FILE_KEY = ObjectKey("exports/e1/file")
_REASON = ExportFailureReason.NETWORK_FILE_UNWRITABLE
_UNRESOLVED = build_unresolved_constraint_problem("ghost", "it holds no decision variable")


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"file_key": _FILE_KEY, "failure_reason": _REASON, "detail": "refused"},
        {"file_key": _FILE_KEY, "detail": "refused"},
        {"failure_reason": _REASON},
        {"detail": "refused"},
    ],
    ids=["nothing", "file-and-failure", "file-and-detail", "failure-without-detail", "detail"],
)
def test_an_outcome_that_is_neither_one_success_nor_one_failure_is_refused(
    fields: dict[str, Any],
) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="an export outcome"):
        ExportOutcome(**fields)


def test_a_success_holding_problems_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="an export outcome"):
        ExportOutcome(file_key=_FILE_KEY, problems=(_UNRESOLVED,))


def test_a_failure_keeps_the_problems_it_was_built_with() -> None:
    # Act
    outcome = ExportOutcome.build_failure(_REASON, "refused", problems=(_UNRESOLVED,))

    # Assert
    assert outcome.problems == (_UNRESOLVED,)


def test_a_failure_built_with_no_problem_holds_none() -> None:
    # Act
    outcome = ExportOutcome.build_failure(_REASON, "refused")

    # Assert
    assert outcome.problems == ()


def test_an_unresolved_constraint_problem_is_located_at_the_constraint() -> None:
    # Act
    problem = build_unresolved_constraint_problem("ghost", "it holds no decision variable")

    # Assert
    assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
        "constraint-unresolved",
        "constraints",
        "ghost",
        "expression",
    )


def test_an_unresolved_constraint_problem_says_what_is_wrong_and_what_to_do() -> None:
    # Act
    problem = build_unresolved_constraint_problem("ghost", "it holds no decision variable")

    # Assert
    assert problem.message == (
        "It holds no decision variable. Correct the constraint, or take it off the network, "
        "then export it again."
    )


def test_an_undated_timesteps_problem_names_no_place_and_quotes_the_label() -> None:
    # Act
    problem = build_undated_timesteps_problem("`h0` is not a date")

    # Assert
    assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
        "timesteps-undated",
        None,
        None,
        None,
    )
    assert problem.message.startswith("`h0` is not a date.")
