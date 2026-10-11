from __future__ import annotations

import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError


def test_an_unknown_run_parameter_is_refused_naming_it_and_the_accepted_keys() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"solver": "highs", "solver_option": {}})

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "'solver_option'" in str(raised.value)
    assert "solver_options" in str(raised.value)


def test_no_run_parameter_builds_with_highs_and_solves_with_calliope_defaults() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    parameters = validate_run_parameters({})

    assert parameters.backend == "highs"
    assert parameters.solve == {}


def test_backend_goes_to_the_build_and_every_other_key_to_the_solve() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    parameters = validate_run_parameters(
        {"backend": "pyomo", "solver": "glpk", "solver_options": {"threads": 1}}
    )

    assert parameters.backend == "pyomo"
    assert parameters.solve == {"solver": "glpk", "solver_options": {"threads": 1}}
