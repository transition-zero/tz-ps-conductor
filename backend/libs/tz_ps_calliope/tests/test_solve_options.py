import pytest
from pydantic import JsonValue
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.solve_options import ACCEPTED_PARAMETERS, ACCEPTED_SOLVER_OPTIONS
from tz_ps_models import InvalidSolveParamsError


def test_every_accepted_parameter_but_a_list_is_declared() -> None:
    declared = {option.name for option in CalliopeFramework().solve_options.options}

    assert set(ACCEPTED_PARAMETERS) - declared == {"shadow_prices"}


def test_a_run_the_solver_accepts_passes_the_declared_options() -> None:
    CalliopeFramework().solve_options.validate_params(
        {
            "backend": "highs",
            "solver_options": {"time_limit": 60, "presolve": "off"},
            "zero_threshold": 1e-9,
        }
    )


@pytest.mark.parametrize("params", [{"solver_option": {}}, {"solver_options": {"log_file": "x"}}])
def test_a_parameter_or_solver_option_off_the_allow_list_is_refused(
    params: dict[str, JsonValue],
) -> None:
    assert "log_file" not in ACCEPTED_SOLVER_OPTIONS
    with pytest.raises(InvalidSolveParamsError):
        CalliopeFramework().solve_options.validate_params(params)
