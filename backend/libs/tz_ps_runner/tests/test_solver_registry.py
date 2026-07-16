"""Phase 3: the solver registry, keyed by framework name.

This is the lookup seam. dw_models stays pure (models are just models), so the
solver is not bolted onto Framework; the runner holds a registry keyed by the
same tidied framework name, so get_solver(network.framework) resolves the
solver an adapter registered for that framework.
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
    register_solver,
)


class _StubSolver(Solver):
    def is_provisioned(self) -> bool:
        return True

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
    ) -> None:
        return None


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level registry state."""
    monkeypatch.setattr("tz_ps_runner.registry._solvers", {})


def test_register_then_get_round_trips() -> None:
    solver = _StubSolver()

    register_solver("pypsa", solver)

    assert get_solver("pypsa") is solver


def test_lookup_is_insensitive_to_case_and_whitespace() -> None:
    # Matches Framework's key tidying so network.framework resolves regardless
    # of how the adapter spelled the name at registration.
    solver = _StubSolver()
    register_solver("PyPSA", solver)

    assert get_solver("  pypsa ") is solver


def test_get_unregistered_solver_raises() -> None:
    with pytest.raises(UnknownSolverError):
        get_solver("osemosys")


def test_re_register_returns_existing_and_does_not_replace() -> None:
    first = _StubSolver()
    second = _StubSolver()

    register_solver("pypsa", first)
    returned = register_solver("pypsa", second)

    assert returned is first
    assert get_solver("pypsa") is first
