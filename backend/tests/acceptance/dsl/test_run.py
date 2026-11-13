import pytest

from tests.acceptance.dsl.run import _get_solver_params, _parse_component


def test_a_component_of_a_type_the_dsl_does_not_know_is_refused_by_name() -> None:
    with pytest.raises(ValueError, match="'store \"battery\"' names no component"):
        _parse_component('store "battery"')


def test_a_framework_is_solved_whatever_the_case_it_is_written_in() -> None:
    assert _get_solver_params("pypsa") == _get_solver_params("PyPSA")


def test_a_framework_the_dsl_cannot_solve_is_refused_by_name() -> None:
    with pytest.raises(ValueError, match="'gridlab' names no framework the run DSL solves"):
        _get_solver_params("gridlab")
