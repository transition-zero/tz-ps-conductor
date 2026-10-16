import pytest
from pydantic import JsonValue
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.solve_options import ACCEPTED_PARAMETERS, ACCEPTED_SOLVER_OPTIONS
from tz_ps_models import InvalidSolveParamsError


def test_every_accepted_parameter_is_declared() -> None:
    declared = {option.name for option in CalliopeFramework().solve_options.options}

    assert set(ACCEPTED_PARAMETERS) == declared


def test_shadow_prices_are_refused_naming_them() -> None:
    assert "shadow_prices" not in ACCEPTED_PARAMETERS
    with pytest.raises(InvalidSolveParamsError, match="shadow_prices"):
        CalliopeFramework().solve_options.validate_params({"shadow_prices": ["balance_demand"]})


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


@pytest.mark.parametrize("backend", ["pyomo", "gurobi"])
def test_a_backend_other_than_highs_is_refused_naming_backend(backend: str) -> None:
    with pytest.raises(InvalidSolveParamsError, match="backend"):
        CalliopeFramework().solve_options.validate_params({"backend": backend})


@pytest.mark.parametrize("name", ["solver", "solver_io"])
def test_a_solver_choice_is_refused_naming_it(name: str) -> None:
    assert name not in ACCEPTED_PARAMETERS
    with pytest.raises(InvalidSolveParamsError, match=name):
        CalliopeFramework().solve_options.validate_params({name: "glpk"})
