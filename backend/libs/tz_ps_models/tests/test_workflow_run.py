from __future__ import annotations

import math

import pytest
from pydantic import JsonValue, ValidationError
from tz_ps_models import WorkflowRunRequest


@pytest.mark.parametrize("number", [math.inf, -math.inf, math.nan], ids=["inf", "-inf", "nan"])
def test_a_solve_param_that_is_not_a_finite_number_is_refused(number: float) -> None:
    # Arrange
    solve_params: dict[str, dict[str, JsonValue]] = {
        "PyPSA": {"solver_options": {"time_limit": number}}
    }

    # Act and assert
    with pytest.raises(ValidationError, match="not a finite number"):
        WorkflowRunRequest(code_hash="ab12", values={}, solve_params=solve_params)


def test_a_finite_solve_param_is_kept() -> None:
    # Arrange
    solve_params: dict[str, dict[str, JsonValue]] = {
        "PyPSA": {"solver_options": {"time_limit": 60.0, "threads": [1, 2]}}
    }

    # Act
    request = WorkflowRunRequest(code_hash="ab12", values={}, solve_params=solve_params)

    # Assert
    assert request.solve_params == solve_params
