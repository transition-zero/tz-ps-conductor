from __future__ import annotations


def test_the_runtime_needs_a_solve_memory_limit_of_at_least_3_gib() -> None:
    from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES

    assert MINIMUM_SOLVE_MEMORY_LIMIT_BYTES == 3_221_225_472
