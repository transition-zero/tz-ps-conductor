from __future__ import annotations

import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError
from tz_ps_solver_sienna.parameters import RunParameters, read_run_parameters


def test_the_parameters_a_run_chose_reach_the_runtime() -> None:
    # Act
    parameters = read_run_parameters(
        {
            "use_slacks": True,
            "time_limit": 30,
            "solver": "highs",
            "solver_options": {"presolve": "on"},
        }
    )

    # Assert
    assert parameters == RunParameters(
        use_slacks=True, time_limit=30.0, solver_options={"presolve": "on"}
    )


def test_a_run_that_chose_nothing_solves_without_slacks_or_a_time_limit() -> None:
    # Act
    parameters = read_run_parameters({})

    # Assert
    assert parameters.build_document() == {"use_slacks": False, "solver_options": {}}


@pytest.mark.parametrize(
    ("params", "named"),
    [
        ({"solver_options": {"log_file": "highs.log"}}, "solver_options.log_file"),
        ({"solver": "gurobi"}, "gurobi"),
        ({"horizon": 24}, "horizon"),
    ],
)
def test_a_choice_the_submission_should_have_refused_is_refused_again(
    params: dict[str, object], named: str
) -> None:
    # Act
    with pytest.raises(SolveError) as raised:
        read_run_parameters(params)

    # Assert
    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert named in (raised.value.detail or "")
