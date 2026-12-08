from __future__ import annotations

import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError


def test_an_unknown_run_parameter_is_refused_naming_it_and_the_accepted_keys() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"solver_option": {}}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "'solver_option'" in str(raised.value)
    assert "solver_options" in str(raised.value)


def test_backend_goes_to_the_build_and_every_other_key_to_the_solve() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    parameters = validate_run_parameters(
        {"backend": "highs", "zero_threshold": 1e-9, "solver_options": {"threads": 1}}, "plan"
    )

    assert parameters.backend == "highs"
    assert parameters.solve == {"zero_threshold": 1e-9, "solver_options": {"threads": 1}}


@pytest.mark.parametrize("backend", ["pyomo", "gurobi"])
def test_a_backend_other_than_highs_is_refused_naming_it(backend: str) -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"backend": backend}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert f"'{backend}'" in str(raised.value)
    assert "highs" in str(raised.value)


@pytest.mark.parametrize("name", ["solver", "solver_io"])
def test_a_solver_choice_is_refused_as_an_unknown_run_parameter(name: str) -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({name: "glpk"}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert f"'{name}'" in str(raised.value)


@pytest.mark.parametrize("option", ["log_file", "solution_file", "write_model_file"])
def test_a_solver_option_off_the_allow_list_is_refused_naming_it(option: str) -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"solver_options": {"threads": 1, option: "/tmp/out"}}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert f"'{option}'" in str(raised.value)
    assert "time_limit" in str(raised.value)


def test_solver_options_that_are_not_a_mapping_are_refused() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"solver_options": ["log_file"]}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "solver_options" in str(raised.value)


def test_every_allowed_solver_option_is_a_highs_option() -> None:
    highspy = pytest.importorskip("highspy")
    from tz_ps_calliope.solve_options import ACCEPTED_SOLVER_OPTIONS

    options = highspy.Highs()
    for name in ACCEPTED_SOLVER_OPTIONS:
        status, _ = options.getOptionValue(name)
        assert status == highspy.HighsStatus.kOk, name


def test_shadow_prices_are_refused_as_an_unknown_run_parameter() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"shadow_prices": ["balance_demand"]}, "plan")

    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "'shadow_prices'" in str(raised.value)


def test_the_capacities_fix_is_kept_out_of_the_solve() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    # Act
    parameters = validate_run_parameters(
        {"fix_optimal_capacities": True, "zero_threshold": 1e-9}, "plan"
    )

    # Assert
    assert parameters.solve == {"zero_threshold": 1e-9}
    assert parameters.fixes_capacities is True


def test_operate_refuses_the_capacities_fix_as_an_unknown_run_parameter() -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    # Act
    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"fix_optimal_capacities": True}, "operate")

    # Assert
    assert "'fix_optimal_capacities'" in str(raised.value)


@pytest.mark.parametrize("tick", ["true", 1])
def test_a_capacities_fix_that_is_not_true_or_false_is_refused_naming_it(tick: object) -> None:
    from tz_ps_solver_calliope.parameters import validate_run_parameters

    # Act
    with pytest.raises(SolveError) as raised:
        validate_run_parameters({"fix_optimal_capacities": tick}, "plan")

    # Assert
    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert "'fix_optimal_capacities'" in str(raised.value)
