"""The registry resolves a solver by framework, falling back to a default.

A framework-agnostic solver (e.g. the remote/event solver) registers as the
default; per-framework local solvers register for their framework specifically.
A framework with a specific solver uses it; anything else falls to the default;
with neither, resolution raises.
"""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    JobId,
    Solver,
    UnknownSolverError,
    get_solver,
    register_default_solver,
    register_solver,
)
from tz_ps_runner.registry import _clear


class _StubSolver(Solver):
    def is_provisioned(self) -> bool:
        return True

    def submit(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        return None


@pytest.fixture(autouse=True)
def clear_registry() -> None:
    _clear()


def test_framework_specific_solver_is_returned() -> None:
    specific = _StubSolver()
    register_solver("pypsa", specific)

    assert get_solver("pypsa") is specific


def test_default_solver_is_used_when_no_specific_one() -> None:
    default = _StubSolver()
    register_default_solver(default)

    assert get_solver("osemosys") is default


def test_specific_solver_wins_over_default() -> None:
    specific = _StubSolver()
    default = _StubSolver()
    register_solver("pypsa", specific)
    register_default_solver(default)

    assert get_solver("pypsa") is specific
    assert get_solver("sienna") is default


def test_no_solver_and_no_default_raises() -> None:
    with pytest.raises(UnknownSolverError):
        get_solver("pypsa")
