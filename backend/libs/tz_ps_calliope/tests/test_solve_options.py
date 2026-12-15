import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.solve_options import ACCEPTED_PARAMETERS
from tz_ps_models import InvalidSolveParamsError, SolveOptionGroup


def test_every_accepted_parameter_is_declared_beside_the_fixes_after_the_solve() -> None:
    declared = {
        option.name
        for option in CalliopeFramework().solve_options.options
        if not option.writes_inputs
    }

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


@pytest.mark.parametrize("backend", ["pyomo", "gurobi"])
def test_a_backend_other_than_highs_is_refused_naming_backend(backend: str) -> None:
    with pytest.raises(InvalidSolveParamsError, match="backend"):
        CalliopeFramework().solve_options.validate_params({"backend": backend})


@pytest.mark.parametrize("name", ["solver", "solver_io"])
def test_a_solver_choice_is_refused_naming_it(name: str) -> None:
    assert name not in ACCEPTED_PARAMETERS
    with pytest.raises(InvalidSolveParamsError, match=name):
        CalliopeFramework().solve_options.validate_params({name: "glpk"})


def test_every_option_of_every_method_is_in_the_calliope_group_but_the_fixes_after_it() -> None:
    # Act
    groups = {
        (option.writes_inputs, option.group)
        for method in CalliopeFramework().methods
        for option in method.options.options
    }

    # Assert
    assert groups == {
        (False, SolveOptionGroup(slug="calliope", label="Calliope")),
        (True, SolveOptionGroup(slug="after-solve", label="After the solve")),
    }
